/*
 * Chaos Bike Berlin — lean mobile routing app.
 * Talks directly to the public brouter.de server using the bundled
 * chaos_bike_berlin profile (uploaded once as a temporary custom profile).
 */
(function () {
    'use strict';

    var CONFIG = {
        host: 'https://brouter.de',
        profileFile: 'profiles/chaos_bike_berlin.brf',
        photon: 'https://photon.komoot.io/api/',
        center: [52.52, 13.405],
        zoom: 12,
        tiles: 'https://{s}.tile-cyclosm.openstreetmap.fr/cyclosm/{z}/{x}/{y}.png',
        tilesAttr:
            '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> · ' +
            '<a href="https://www.cyclosm.org/">CyclOSM</a> · routing <a href="https://brouter.de">BRouter</a>',
    };

    // travel modes: the bundled chaos profile (uploaded), or brouter.de's own profiles
    var MODES = [
        {
            id: 'chaos',
            label: 'Chaos',
            title: 'Chaos Bike Berlin: quiet streets, no cobbles',
            profile: null,
            verb: 'by bike',
        },
        {
            id: 'bike',
            label: 'Bike',
            title: 'Trekking bike: cycle paths and calm roads',
            profile: 'trekking',
            verb: 'by bike',
        },
        {
            id: 'fast',
            label: 'Fast',
            title: 'Fast bike: direct, takes main roads',
            profile: 'fastbike',
            verb: 'by fast bike',
        },
        {
            id: 'foot',
            label: 'Foot',
            title: 'On foot: footpaths, parks, steps',
            profile: 'hiking-mountain',
            verb: 'on foot',
        },
    ];
    var store = {
        get: function (k, d) {
            try {
                var v = localStorage.getItem('cbb.' + k);
                return v == null ? d : JSON.parse(v);
            } catch (e) {
                return d;
            }
        },
        set: function (k, v) {
            try {
                localStorage.setItem('cbb.' + k, JSON.stringify(v));
            } catch (e) {
                /* private mode */
            }
        },
    };

    var state = {
        mode: store.get('mode', 'chaos'),
        here: null, // the latest GPS fix: L.LatLng
        hereAcc: 0,
        hereLayer: null,
        watching: false,
        rows: [], // { latlng, name, marker }
        customId: null,
        routeLayer: null,
        casingLayer: null,
        meMarker: null,
        routeReq: 0,
        altIdx: 0, // 0 = main route, 1..3 = alternatives
        surfaceSegments: null, // { groupName: [ [latlng,...], ... ] }
        hoverLayer: null,
        lastRoute: null, // { coords: [[lon, lat, ele], ...], dist, time }
    };

    var map, $stops, $sheet, busyEl;

    // ---------- helpers ----------
    function el(id) {
        return document.getElementById(id);
    }
    function fmtDist(m) {
        return m >= 1000 ? (m / 1000).toFixed(m < 10000 ? 2 : 1) + ' km' : Math.round(m) + ' m';
    }
    function fmtTime(s) {
        s = Math.round(s);
        var h = Math.floor(s / 3600),
            m = Math.round((s % 3600) / 60);
        return h > 0 ? h + ':' + String(m).padStart(2, '0') + ' h' : m + ' min';
    }
    var toastT;
    function toast(msg) {
        var t = el('toast');
        t.textContent = msg;
        t.classList.add('show');
        clearTimeout(toastT);
        toastT = setTimeout(function () {
            t.classList.remove('show');
        }, 3200);
    }
    function busy(on) {
        busyEl.classList.toggle('show', !!on);
    }
    function debounce(fn, ms) {
        var t;
        return function () {
            var a = arguments,
                self = this;
            clearTimeout(t);
            t = setTimeout(function () {
                fn.apply(self, a);
            }, ms);
        };
    }

    // ---------- map ----------
    function initMap() {
        map = L.map('map', { zoomControl: false, attributionControl: true }).setView(CONFIG.center, CONFIG.zoom);
        setTiles();
        L.control.zoom({ position: 'bottomright' }).addTo(map);
        map.on('click', function (e) {
            addPointFromMap(e.latlng);
        });
        window.cbbMap = map; // handle for debugging / e2e checks
    }

    // CyclOSM has no high-resolution tiles. Sharp: on a dense screen the next zoom level's tiles at half size
    // (crisp, smaller type). Large text: the tiles as they are, scaled up (soft on a phone)
    var tiles;
    function setTiles() {
        var sharp = store.get('sharp', true) && (window.devicePixelRatio || 1) > 1.4;
        if (tiles) map.removeLayer(tiles);
        tiles = L.tileLayer(CONFIG.tiles, {
            maxZoom: 20,
            maxNativeZoom: 20,
            subdomains: 'abc',
            detectRetina: sharp,
            attribution: CONFIG.tilesAttr,
        }).addTo(map);
        var b = el('textBtn');
        if (b) b.textContent = store.get('sharp', true) ? 'Larger map text' : 'Sharper map';
    }

    function wpColor(i, n) {
        if (i === 0) return '#1f7a3a'; // start
        if (i === n - 1) return '#d6452f'; // end
        return '#2f6fdb'; // via
    }
    function wpIcon(label, color) {
        return L.divIcon({
            className: '',
            html: '<div class="wp-marker" style="background:' + color + '"><span>' + label + '</span></div>',
            iconSize: [26, 26],
            iconAnchor: [13, 26],
        });
    }

    function refreshMarkers() {
        var n = state.rows.length;
        state.rows.forEach(function (row, i) {
            if (!row.latlng) {
                if (row.marker) {
                    map.removeLayer(row.marker);
                    row.marker = null;
                }
                return;
            }
            var color = wpColor(i, n),
                label = i + 1;
            if (!row.marker) {
                row.marker = L.marker(row.latlng, {
                    icon: wpIcon(label, color),
                    draggable: true,
                }).addTo(map);
                row.marker.on('dragstart', function () {
                    row.marker._dragging = true;
                });
                row.marker.on('dragend', function () {
                    var ll = row.marker.getLatLng();
                    row.latlng = ll;
                    nameRow(row, ll);
                    // ignore the click Leaflet may emit right after a drag
                    setTimeout(function () {
                        row.marker._dragging = false;
                    }, 0);
                    route();
                });
                // tap a placed waypoint to delete it (marker clicks don't reach the map)
                row.marker.on('click', function () {
                    if (row.marker._dragging) return;
                    var div = document.createElement('div');
                    div.className = 'pin-pop';
                    div.innerHTML =
                        '<div class="pin-name"></div><button type="button" class="btn secondary small">Remove</button>';
                    div.firstChild.textContent = shortName(row);
                    div.lastChild.addEventListener('click', function () {
                        map.closePopup();
                        clearOrRemoveRow(state.rows.indexOf(row));
                    });
                    L.popup({ offset: [0, -22], closeButton: false, className: 'cbb-popup' })
                        .setLatLng(row.latlng)
                        .setContent(div)
                        .openOn(map);
                });
            } else {
                row.marker.setLatLng(row.latlng);
                row.marker.setIcon(wpIcon(label, color));
            }
        });
    }

    // ---------- stop rows ----------
    function ensureMinRows() {
        while (state.rows.length < 2) state.rows.push({ latlng: null, name: '', marker: null });
    }

    var GRIP_SVG =
        '<svg viewBox="0 0 20 20" width="14" height="14"><g fill="currentColor">' +
        '<circle cx="7" cy="5" r="1.4"/><circle cx="13" cy="5" r="1.4"/>' +
        '<circle cx="7" cy="10" r="1.4"/><circle cx="13" cy="10" r="1.4"/>' +
        '<circle cx="7" cy="15" r="1.4"/><circle cx="13" cy="15" r="1.4"/></g></svg>';

    function placeholderFor(i, n) {
        return i === 0 ? 'Start: address or tap the map' : i === n - 1 ? 'Where to?' : 'Stop on the way';
    }

    // a pin gets the name of the street it is on (Photon reverse), "Pin" until then
    function nameRow(row, ll) {
        row.name = 'Pin';
        if (row.dom && row.dom.input) row.dom.input.value = '';
        if (row.dom && row.dom.input) row.dom.input.placeholder = 'Finding the street…';
        fetch(
            CONFIG.photon.replace('/api/', '/reverse') +
                '?lat=' +
                ll.lat.toFixed(6) +
                '&lon=' +
                ll.lng.toFixed(6) +
                '&limit=1&lang=de'
        )
            .then(function (r) {
                return r.json();
            })
            .then(function (d) {
                var f = d && d.features && d.features[0];
                if (!f || row.latlng !== ll) return;
                var p = f.properties || {};
                var street = [p.street, p.housenumber].filter(Boolean).join(' ');
                row.name = street || p.name || p.district || p.city || 'Pin';
                if (p.district && row.name !== p.district) row.name += ', ' + p.district;
            })
            .catch(function () {})
            .then(function () {
                if (row.dom && row.dom.input && row.latlng === ll) {
                    row.dom.input.value = row.name === 'Pin' ? ll.lat.toFixed(5) + ', ' + ll.lng.toFixed(5) : row.name;
                    refreshDecorations();
                }
                updateSummary();
            });
    }

    function buildRows() {
        ensureMinRows();
        $stops.innerHTML = '';
        Array.prototype.forEach.call(document.querySelectorAll('.planner > .suggest'), function (n) {
            n.remove();
        });
        var n = state.rows.length;
        state.rows.forEach(function (row, i) {
            var wrap = document.createElement('div');
            wrap.className = 'stop-row';

            var grip = document.createElement('div');
            grip.className = 'drag-handle';
            grip.title = 'Drag to reorder';
            grip.innerHTML = GRIP_SVG;

            var dot = document.createElement('div');
            dot.className = 'stop-dot';
            dot.style.background = wpColor(i, n);
            dot.textContent = i + 1;

            var input = document.createElement('input');
            input.className = 'stop-input';
            input.type = 'text';
            input.autocomplete = 'off';
            input.placeholder = placeholderFor(i, n);
            input.value = row.name || '';

            var act = document.createElement('button');
            act.className = 'stop-act';
            act.type = 'button';
            act.innerHTML =
                '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M19 6.4 17.6 5 12 10.6 6.4 5 5 6.4 10.6 12 5 17.6 6.4 19 12 13.4 17.6 19 19 17.6 13.4 12z"/></svg>';
            act.title = 'Remove';
            act.setAttribute('aria-label', 'Remove this stop');

            var suggest = document.createElement('div');
            suggest.className = 'suggest';
            suggest.style.display = 'none';

            row.dom = { wrap: wrap, dot: dot, input: input, suggest: suggest };

            input.addEventListener(
                'input',
                debounce(function () {
                    geocode(input.value.trim(), row);
                }, 260)
            );
            input.addEventListener('focus', function () {
                if (row.latlng) input.select();
                geocode(row.latlng ? '' : input.value.trim(), row);
            });
            input.addEventListener('keydown', function (e) {
                if (e.key === 'Enter' && row.items && row.items.length) {
                    e.preventDefault();
                    choose(row, row.items[0]);
                } else if (e.key === 'Escape') {
                    input.blur();
                }
            });
            input.enterKeyHint = 'search';
            input.addEventListener('blur', function () {
                setTimeout(function () {
                    suggest.style.display = 'none';
                }, 180);
            });
            act.addEventListener('click', function () {
                clearOrRemoveRow(state.rows.indexOf(row));
            });

            wrap.appendChild(grip);
            wrap.appendChild(dot);
            wrap.appendChild(input);
            wrap.appendChild(act);
            // the list hangs under the whole planner card, outside its scrolling body
            el('planner').appendChild(suggest);
            $stops.appendChild(wrap);
        });

        $stops.classList.toggle('single', n < 3 && !state.rows[0].latlng && !state.rows[1].latlng);
        // drag-and-drop reorder (touch + mouse), dragging only via the grip
        if (state.sortable) state.sortable.destroy();
        state.sortable = Sortable.create($stops, {
            handle: '.drag-handle',
            animation: 150,
            onEnd: function (evt) {
                if (evt.oldIndex === evt.newIndex) return;
                var item = state.rows.splice(evt.oldIndex, 1)[0];
                state.rows.splice(evt.newIndex, 0, item);
                refreshDecorations(); // Sortable already moved the DOM node; just re-label
                refreshMarkers();
                route();
            },
        });
    }

    // update dot numbers/colors + placeholders in place (after a drag reorder)
    function refreshDecorations() {
        var n = state.rows.length;
        state.rows.forEach(function (row, i) {
            if (!row.dom) return;
            row.dom.dot.style.background = wpColor(i, n);
            row.dom.dot.textContent = i + 1;
            row.dom.input.placeholder = placeholderFor(i, n);
        });
    }

    function clearOrRemoveRow(i) {
        var row = state.rows[i];
        if (row.marker) {
            map.removeLayer(row.marker);
            row.marker = null;
        }
        if (state.rows.length > 2) {
            state.rows.splice(i, 1);
        } else {
            row.latlng = null;
            row.name = '';
        }
        buildRows();
        refreshMarkers();
        route();
    }

    function setRow(i, latlng, name) {
        var row = state.rows[i];
        row.latlng = latlng;
        row.name = name;
        if (row.dom && row.dom.input) row.dom.input.value = name;
        refreshMarkers();
        route();
    }

    function firstEmptyIndex() {
        for (var i = 0; i < state.rows.length; i++) if (!state.rows[i].latlng) return i;
        return -1;
    }

    // "flight of the crow" cheapest insertion: index that adds the least
    // straight-line detour (keeps existing points in order). Returns 0..n.
    function bestInsertionIndex(P) {
        var pts = state.rows.map(function (r) {
            return r.latlng;
        });
        var n = pts.length;
        if (n < 2) return n;
        var best = n,
            bestCost = Infinity;
        for (var k = 0; k <= n; k++) {
            var cost;
            if (k === 0) cost = P.distanceTo(pts[0]);
            else if (k === n) cost = pts[n - 1].distanceTo(P);
            else cost = pts[k - 1].distanceTo(P) + P.distanceTo(pts[k]) - pts[k - 1].distanceTo(pts[k]);
            if (cost < bestCost) {
                bestCost = cost;
                best = k;
            }
        }
        return best;
    }

    function addPointFromMap(latlng, force) {
        if (!force && el('planner').classList.contains('collapsed') && state.lastRoute) {
            // with a route on screen a stray tap would add a stop: say how instead
            toast('Long-press the map to add a stop');
            return;
        }
        var i = firstEmptyIndex();
        if (i === -1) {
            // all stops set -> insert where it best fits along the route
            i = bestInsertionIndex(latlng);
            state.rows.splice(i, 0, { latlng: null, name: '', marker: null });
            buildRows();
        }
        setRow(i, latlng, 'Pin');
        nameRow(state.rows[i], latlng);
        autoStart();
    }

    // ---------- geocoding (Photon) ----------
    var geoSeq = 0;
    function geocode(q, row) {
        var box = row.dom.suggest;
        if (q.length < 2) {
            renderStarters(row);
            return;
        }
        var c = state.here || map.getCenter();
        var url =
            CONFIG.photon +
            '?q=' +
            encodeURIComponent(q) +
            '&limit=8&lang=de&lat=' +
            c.lat.toFixed(4) +
            '&lon=' +
            c.lng.toFixed(4) +
            '&location_bias_scale=0.4&zoom=12';
        var seq = ++geoSeq;
        fetch(url)
            .then(function (r) {
                return r.json();
            })
            .then(function (data) {
                if (seq !== geoSeq || document.activeElement !== row.dom.input) return; // a newer search, or gone
                var seen = {},
                    items = [];
                ((data && data.features) || []).forEach(function (f) {
                    var lab = labelFor(f.properties || {});
                    var key = lab.main + '|' + lab.sub;
                    if (seen[key]) return;
                    seen[key] = 1;
                    var co = f.geometry.coordinates,
                        ll = L.latLng(co[1], co[0]);
                    // the same name close by (a bridge, its bus stops, its street): one entry is enough
                    for (var k = 0; k < items.length; k++)
                        if (items[k].main === lab.main && items[k].ll.distanceTo(ll) < 300) return;
                    items.push({ main: lab.main, sub: lab.sub, ll: ll });
                });
                renderSuggest(row, items.slice(0, 6), items.length ? '' : 'Nothing found for “' + q + '”');
            })
            .catch(function () {
                if (seq === geoSeq) renderSuggest(row, [], 'No connection to the address search');
            });
    }
    // an empty field: your location and the places you went to lately
    function renderStarters(row) {
        var items = [{ main: 'My location', sub: state.here ? 'where you are now' : 'uses the GPS', here: true }];
        store.get('recent', []).forEach(function (r) {
            items.push({ main: r.main, sub: r.sub, ll: L.latLng(r.lat, r.lng), recent: true });
        });
        renderSuggest(row, items);
    }
    function remember(item) {
        if (item.here) return;
        var list = store.get('recent', []).filter(function (r) {
            return r.main !== item.main || r.sub !== item.sub;
        });
        list.unshift({ main: item.main, sub: item.sub, lat: +item.ll.lat.toFixed(6), lng: +item.ll.lng.toFixed(6) });
        store.set('recent', list.slice(0, 6));
    }
    function choose(row, item) {
        var i = state.rows.indexOf(row);
        row.dom.suggest.style.display = 'none';
        row.dom.input.blur();
        if (item.here) {
            withHere(function (ll) {
                setRow(state.rows.indexOf(row), ll, 'My location');
            });
            return;
        }
        remember(item);
        setRow(i, item.ll, item.main + (item.sub ? ', ' + item.sub : ''));
        if (activeLatLngs().length < 2) map.setView(item.ll, Math.max(map.getZoom(), 15));
        autoStart();
    }

    function labelFor(p) {
        var street = [p.street, p.housenumber].filter(Boolean).join(' ');
        var main = p.name || street || p.city || 'Unnamed';
        var where = [p.name && street ? street : '', p.district || p.locality, p.city !== main ? p.city : ''];
        if (p.country && p.country !== 'Deutschland' && p.country !== 'Germany') where.push(p.country);
        return { main: main, sub: where.filter(Boolean).join(', ') };
    }

    var PIN_SVG =
        '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 2a7 7 0 0 0-7 7c0 5.2 7 13 7 13s7-7.8 7-13a7 7 0 0 0-7-7Zm0 9.5A2.5 2.5 0 1 1 12 6.5a2.5 2.5 0 0 1 0 5Z"/></svg>';
    var HERE_SVG =
        '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Zm9 3h-2.06A7 7 0 0 0 13 5.06V3h-2v2.06A7 7 0 0 0 5.06 11H3v2h2.06A7 7 0 0 0 11 18.94V21h2v-2.06A7 7 0 0 0 18.94 13H21v-2Z"/></svg>';
    var CLOCK_SVG =
        '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm0 18a8 8 0 1 1 0-16 8 8 0 0 1 0 16Zm.5-13H11v6l5.2 3.2.8-1.3-4.5-2.7V7Z"/></svg>';
    function renderSuggest(row, items, empty) {
        var box = row.dom.suggest;
        box.innerHTML = '';
        row.items = items;
        if (!items.length) {
            if (!empty) {
                box.style.display = 'none';
                return;
            }
            box.innerHTML = '<div class="suggest-empty"></div>';
            box.firstChild.textContent = empty;
            box.style.display = 'block';
            return;
        }
        var from = state.here || null;
        items.forEach(function (it) {
            var item = document.createElement('div');
            item.className = 'suggest-item' + (it.here ? ' here' : '');
            item.innerHTML =
                '<span class="s-ico">' +
                (it.here ? HERE_SVG : it.recent ? CLOCK_SVG : PIN_SVG) +
                '</span>' +
                '<span class="s-text"><span class="s-main"></span><span class="s-sub"></span></span><span class="s-dist"></span>';
            item.querySelector('.s-main').textContent = it.main;
            item.querySelector('.s-sub').textContent = it.sub;
            if (from && it.ll) item.querySelector('.s-dist').textContent = fmtDist(from.distanceTo(it.ll));
            // pointerdown: before the field loses focus
            item.addEventListener('pointerdown', function (e) {
                e.preventDefault();
                choose(row, it);
            });
            box.appendChild(item);
        });
        box.style.display = 'block';
    }

    // ---------- current location ----------
    // once allowed, the GPS is followed: a dot with its accuracy; "My location" means the latest fix
    function follow(then) {
        if (!navigator.geolocation) {
            toast('No location on this device');
            return;
        }
        if (state.watching) {
            if (then && state.here) then(state.here);
            else if (then) state.waitingHere = then;
            return;
        }
        state.watching = true;
        state.waitingHere = then;
        navigator.geolocation.watchPosition(
            function (pos) {
                var ll = L.latLng(pos.coords.latitude, pos.coords.longitude);
                state.here = ll;
                state.hereAcc = pos.coords.accuracy || 0;
                drawHere();
                el('locateBtn').classList.remove('locating');
                if (state.waitingHere) {
                    var f = state.waitingHere;
                    state.waitingHere = null;
                    f(ll);
                }
            },
            function (err) {
                state.watching = false;
                el('locateBtn').classList.remove('locating');
                state.waitingHere = null;
                toast(err.code === 1 ? 'Location is not allowed for this app' : 'No location fix yet');
            },
            { enableHighAccuracy: true, timeout: 20000, maximumAge: 10000 }
        );
    }
    function withHere(f) {
        if (state.here) return f(state.here);
        el('locateBtn').classList.add('locating');
        follow(f);
    }
    function drawHere() {
        if (!state.hereLayer) {
            state.hereAccLayer = L.circle(state.here, {
                radius: state.hereAcc,
                className: 'here-acc',
                interactive: false,
            }).addTo(map);
            state.hereLayer = L.marker(state.here, {
                icon: L.divIcon({
                    className: '',
                    html: '<div class="here-dot"></div>',
                    iconSize: [22, 22],
                    iconAnchor: [11, 11],
                }),
                interactive: false,
                keyboard: false,
            }).addTo(map);
        } else {
            state.hereLayer.setLatLng(state.here);
            state.hereAccLayer.setLatLng(state.here).setRadius(state.hereAcc);
        }
        // a start that is "My location" moves along with you, until a route is planned
        var r0 = state.rows[0];
        if (r0 && r0.name === 'My location' && !state.lastRoute) {
            r0.latlng = state.here;
            refreshMarkers();
        }
    }
    function locate() {
        withHere(function (ll) {
            map.setView(ll, Math.max(map.getZoom(), 16));
            if (!activeLatLngs().length) setRow(0, ll, 'My location');
        });
    }
    // a destination but no start: start where you are
    function autoStart() {
        var set = activeLatLngs();
        if (set.length !== 1 || state.rows[0].latlng) return;
        withHere(function (ll) {
            if (!state.rows[0].latlng) setRow(0, ll, 'My location');
        });
    }

    // ---------- profile ----------
    function uploadProfile() {
        return fetch(CONFIG.profileFile)
            .then(function (r) {
                return r.text();
            })
            .then(function (txt) {
                return fetch(CONFIG.host + '/brouter/profile', {
                    method: 'POST',
                    headers: { 'Content-Type': 'text/plain' },
                    body: txt,
                });
            })
            .then(function (r) {
                return r.json();
            })
            .then(function (j) {
                if (j && j.profileid) {
                    state.customId = j.profileid;
                    return j.profileid;
                }
                throw new Error(j && j.error ? j.error : 'profile upload failed');
            });
    }

    // ---------- routing ----------
    function activeLatLngs() {
        return state.rows.filter(function (r) {
            return r.latlng;
        });
    }

    function shortName(r) {
        var n = r.name || '';
        if (/^-?\d+\.\d{3,}/.test(n)) return 'Pin';
        return n.split(',')[0] || 'Pin';
    }
    function updateSummary() {
        var set = activeLatLngs();
        var s = el('plannerSummary'),
            sub = el('plannerSub');
        if (!s) return;
        if (set.length === 0) {
            s.textContent = 'Plan a route';
        } else if (set.length === 1) {
            s.textContent = shortName(set[0]);
        } else {
            s.textContent = shortName(set[0]) + ' → ' + shortName(set[set.length - 1]);
        }
        var via = Math.max(0, set.length - 2),
            r = state.lastRoute;
        sub.textContent =
            (r ? fmtDist(r.dist) + ' · ' + fmtTime(r.time) + ' ' + mode().verb : '') +
            (via ? (r ? ' · ' : '') + via + (via === 1 ? ' stop' : ' stops') + ' on the way' : '');
    }
    function setPlanner(open) {
        var p = el('planner');
        p.classList.toggle('collapsed', !open);
        el('plannerToggle').setAttribute('aria-expanded', String(open));
    }

    function route() {
        updateSummary();
        var pts = activeLatLngs();
        if (pts.length < 2) {
            clearRoute();
            return;
        }
        var doRoute = function () {
            var lonlats = pts
                .map(function (r) {
                    return r.latlng.lng.toFixed(6) + ',' + r.latlng.lat.toFixed(6);
                })
                .join('|');
            var url =
                CONFIG.host +
                '/brouter?lonlats=' +
                lonlats +
                '&profile=' +
                profileId() +
                '&alternativeidx=' +
                state.altIdx +
                '&format=geojson';
            var reqId = ++state.routeReq;
            busy(true);
            fetch(url)
                .then(function (r) {
                    return r.headers.get('Content-Type') && r.headers.get('Content-Type').indexOf('json') !== -1
                        ? r.json()
                        : r.text().then(function (t) {
                              throw new Error(t);
                          });
                })
                .then(function (geo) {
                    if (reqId !== state.routeReq) return; // stale
                    busy(false);
                    drawRoute(geo);
                })
                .catch(function (e) {
                    if (reqId !== state.routeReq) return;
                    busy(false);
                    // profile may have expired on the server → re-upload once and retry
                    if (/profile/i.test(String(e.message))) {
                        uploadProfile()
                            .then(doRoute)
                            .catch(function () {
                                toast('Routing unavailable');
                            });
                    } else if (state.altIdx > 0) {
                        // this alternative doesn't exist for the trip → fall back to main
                        state.altIdx = 0;
                        updateAlts();
                        toast('No alternative for this trip');
                        doRoute();
                    } else {
                        toast('No route found');
                    }
                });
        };
        if (!profileId()) {
            uploadProfile()
                .then(doRoute)
                .catch(function () {
                    toast('Could not load routing profile');
                });
        } else {
            doRoute();
        }
    }

    function mode() {
        for (var i = 0; i < MODES.length; i++) if (MODES[i].id === state.mode) return MODES[i];
        return MODES[0];
    }
    function profileId() {
        return mode().profile || state.customId;
    }
    function buildModes() {
        var host = el('modes');
        host.innerHTML = '';
        MODES.forEach(function (m) {
            var b = document.createElement('button');
            b.type = 'button';
            b.className = 'mode' + (m.id === state.mode ? ' active' : '');
            b.innerHTML = MODE_ICON[m.id] + '<span></span>';
            b.querySelector('span').textContent = m.label;
            b.title = m.title;
            b.setAttribute('aria-pressed', String(m.id === state.mode));
            b.addEventListener('click', function () {
                if (state.mode === m.id) return;
                state.mode = m.id;
                store.set('mode', m.id);
                state.altIdx = 0;
                updateAlts();
                buildModes();
                toast(m.title);
                route();
            });
            host.appendChild(b);
        });
    }
    var MODE_ICON = {
        chaos: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M5 20.5A3.5 3.5 0 1 1 5 13.5a3.5 3.5 0 0 1 0 7Zm0-1.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4Zm14 1.5a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7Zm0-1.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM15 5.5a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3ZM10.6 8.1 8.3 10.4 11 12.6V17H9.5v-3.7L6.3 10.8a1.3 1.3 0 0 1-.1-1.9l3.4-3.4a1.3 1.3 0 0 1 1.9 0L13.8 7.8c.7.7 1.6 1.2 2.7 1.2v1.5c-1.6 0-3-.7-4-1.7l-1.9-.7Z"/><path fill="currentColor" d="M17.5 3l.6 1.4 1.4.6-1.4.6-.6 1.4-.6-1.4-1.4-.6 1.4-.6z"/></svg>',
        bike: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M5 20.5A3.5 3.5 0 1 1 5 13.5a3.5 3.5 0 0 1 0 7Zm0-1.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4Zm14 1.5a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7Zm0-1.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM15 5.5a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3ZM10.6 8.1 8.3 10.4 11 12.6V17H9.5v-3.7L6.3 10.8a1.3 1.3 0 0 1-.1-1.9l3.4-3.4a1.3 1.3 0 0 1 1.9 0L13.8 7.8c.7.7 1.6 1.2 2.7 1.2v1.5c-1.6 0-3-.7-4-1.7l-1.9-.7Z"/></svg>',
        fast: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M5 20.5A3.5 3.5 0 1 1 5 13.5a3.5 3.5 0 0 1 0 7Zm0-1.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4Zm14 1.5a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7Zm0-1.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM15 5.5a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3ZM10.6 8.1 8.3 10.4 11 12.6V17H9.5v-3.7L6.3 10.8a1.3 1.3 0 0 1-.1-1.9l3.4-3.4a1.3 1.3 0 0 1 1.9 0L13.8 7.8c.7.7 1.6 1.2 2.7 1.2v1.5c-1.6 0-3-.7-4-1.7l-1.9-.7Z"/><path fill="currentColor" d="M1 6h5v1.4H1zm1 3h3v1.4H2z"/></svg>',
        foot: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M13.5 5.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM9.8 8.9 7 23h2.1l1.8-8 2.1 2v6h2v-7.5l-2.1-2 .6-3A7.3 7.3 0 0 0 19 13v-2c-1.9 0-3.5-1-4.3-2.4l-1-1.6c-.4-.6-1-1-1.7-1-.3 0-.5.1-.8.1L6 8.3V13h2V9.6l1.8-.7"/></svg>',
    };

    function clearRoute() {
        if (state.routeLayer) {
            map.removeLayer(state.routeLayer);
            state.routeLayer = null;
        }
        if (state.casingLayer) {
            map.removeLayer(state.casingLayer);
            state.casingLayer = null;
        }
        clearSurfaceHighlight();
        showAlts(false);
        state.lastRoute = null;
        setSheet('hidden');
        setPlanner(true);
        updateSummary();
    }

    function drawRoute(geo) {
        var f = geo.features && geo.features[0];
        if (!f) {
            toast('No route found');
            return;
        }
        var coords = f.geometry.coordinates.map(function (c) {
            return [c[1], c[0]];
        });
        clearSurfaceHighlight();
        if (state.routeLayer) map.removeLayer(state.routeLayer);
        if (state.casingLayer) map.removeLayer(state.casingLayer);
        state.casingLayer = L.polyline(coords, { color: '#fff', weight: 9, opacity: 0.95 }).addTo(map);
        state.routeLayer = L.polyline(coords, { color: '#1f7a3a', weight: 5, opacity: 1 }).addTo(map);

        var p = f.properties || {};
        state.lastRoute = {
            coords: f.geometry.coordinates,
            dist: parseFloat(p['track-length'] || 0),
            time: parseFloat(p['total-time'] || 0),
        };
        el('statDist').textContent = fmtDist(parseFloat(p['track-length'] || 0));
        el('statTime').textContent = fmtTime(parseFloat(p['total-time'] || 0));
        el('statTimeLbl').textContent = state.mode === 'foot' ? 'walking time' : 'riding time';
        el('statAscend').textContent = Math.round(parseFloat(p['filtered ascend'] || 0)) + ' m';

        buildElevation(f.geometry.coordinates);
        buildSurface(p.messages, coords);
        showAlts(true);
        updateAlts();
        // open fully on the first route so alternatives + surface + elevation are
        // visible; keep the user's chosen state when only switching alternatives
        // a fresh route: planner folds to one line, the sheet peeks, the route fills the map between them
        var fresh = $sheet.getAttribute('aria-hidden') === 'true';
        if (!document.activeElement || !document.activeElement.classList.contains('stop-input')) setPlanner(false);
        if (fresh) setSheet('collapsed');
        updateSummary();
        fitRoute();
    }
    function fitRoute() {
        if (!state.routeLayer) return;
        var top = el('planner').getBoundingClientRect().bottom + 24;
        var peek = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--peek')) || 0;
        map.fitBounds(state.routeLayer.getBounds(), { paddingTopLeft: [28, top], paddingBottomRight: [76, peek + 28] });
    }

    // ---------- elevation chart ----------
    function buildElevation(coords) {
        var host = el('elevation');
        if (!coords || coords.length < 2 || coords[0].length < 3) {
            host.innerHTML = '<div class="empty">No elevation data</div>';
            return;
        }
        var W = 320,
            H = 120,
            padL = 28,
            padB = 16,
            padT = 8;
        var dist = [0],
            ele = [coords[0][2]],
            total = 0,
            min = coords[0][2],
            max = coords[0][2];
        for (var i = 1; i < coords.length; i++) {
            total += L.latLng(coords[i - 1][1], coords[i - 1][0]).distanceTo(L.latLng(coords[i][1], coords[i][0]));
            dist.push(total);
            var e = coords[i][2];
            ele.push(e);
            if (e < min) min = e;
            if (e > max) max = e;
        }
        if (max - min < 1) max = min + 1;
        var sx = function (d) {
            return padL + (d / total) * (W - padL - 4);
        };
        var sy = function (e) {
            return padT + (1 - (e - min) / (max - min)) * (H - padT - padB);
        };
        var line = '',
            area = 'M' + sx(0) + ',' + (H - padB);
        for (var j = 0; j < dist.length; j++) {
            var X = sx(dist[j]).toFixed(1),
                Y = sy(ele[j]).toFixed(1);
            line += (j === 0 ? 'M' : 'L') + X + ',' + Y;
            area += 'L' + X + ',' + Y;
        }
        area += 'L' + sx(total) + ',' + (H - padB) + 'Z';
        var svg =
            '<svg viewBox="0 0 ' +
            W +
            ' ' +
            H +
            '" preserveAspectRatio="none">' +
            '<path class="el-area" d="' +
            area +
            '"/>' +
            '<path class="el-line" d="' +
            line +
            '"/>' +
            '<text class="el-axis" x="2" y="' +
            (sy(max) + 4) +
            '">' +
            Math.round(max) +
            'm</text>' +
            '<text class="el-axis" x="2" y="' +
            (H - padB) +
            '">' +
            Math.round(min) +
            'm</text>' +
            '</svg>';
        host.innerHTML = svg;
    }

    // ---------- surface breakdown ----------
    var SURFACE_GROUPS = [
        { test: /asphalt|paved|concrete|paving_stones/, name: 'Paved', color: '#2e7d32' },
        { test: /compacted|fine_gravel|gravel/, name: 'Gravel', color: '#a1887f' },
        { test: /ground|dirt|earth|mud|grass|sand|unpaved/, name: 'Unpaved', color: '#8d6e63' },
        { test: /cobblestone|sett/, name: 'Cobble/Sett', color: '#e53935' },
    ];
    function classifySurface(tags) {
        var m = /surface=([^\s;]+)/.exec(tags || '');
        var s = m ? m[1] : '';
        for (var i = 0; i < SURFACE_GROUPS.length; i++) if (SURFACE_GROUPS[i].test.test(s)) return SURFACE_GROUPS[i];
        return { name: 'Unknown', color: '#b0bec5' };
    }

    function surfaceColor(name) {
        for (var i = 0; i < SURFACE_GROUPS.length; i++)
            if (SURFACE_GROUPS[i].name === name) return SURFACE_GROUPS[i].color;
        return '#b0bec5';
    }

    // messages = brouter per-segment data, coords = route geometry as [lat,lng,...]
    function buildSurface(messages, coords) {
        var bar = el('surfaceBar'),
            legend = el('surfaceLegend');
        bar.innerHTML = '';
        legend.innerHTML = '';
        state.surfaceSegments = null;
        if (!messages || messages.length < 2) {
            legend.innerHTML = '<div class="empty">No surface data</div>';
            return;
        }
        var header = messages[0];
        var loni = header.indexOf('Longitude'),
            lati = header.indexOf('Latitude'),
            di = header.indexOf('Distance'),
            wi = header.indexOf('WayTags');
        if (di === -1 || wi === -1) return;

        // map each route vertex (microdegree key) to its index, to slice geometry per segment
        var idxMap = {};
        if (coords) {
            for (var k = 0; k < coords.length; k++) {
                idxMap[Math.round(coords[k][0] * 1e6) + ',' + Math.round(coords[k][1] * 1e6)] = k;
            }
        }

        var acc = {},
            geom = {},
            total = 0,
            prevIdx = 0;
        for (var i = 1; i < messages.length; i++) {
            var d = parseFloat(messages[i][di]) || 0;
            var g = classifySurface(messages[i][wi]);
            acc[g.name] = acc[g.name] || { dist: 0, color: g.color };
            acc[g.name].dist += d;
            total += d;

            if (coords) {
                var key = parseInt(messages[i][lati], 10) + ',' + parseInt(messages[i][loni], 10);
                var idx = idxMap[key];
                if (idx != null && idx > prevIdx) {
                    geom[g.name] = geom[g.name] || [];
                    geom[g.name].push(coords.slice(prevIdx, idx + 1));
                    prevIdx = idx;
                }
            }
        }
        if (!total) return;
        state.surfaceSegments = geom;

        var entries = Object.keys(acc)
            .map(function (k2) {
                return { name: k2, dist: acc[k2].dist, color: acc[k2].color };
            })
            .sort(function (a, b) {
                return b.dist - a.dist;
            });
        entries.forEach(function (e) {
            var pct = (e.dist / total) * 100;
            var seg = document.createElement('div');
            seg.className = 'seg';
            seg.style.width = pct + '%';
            seg.style.background = e.color;
            seg.title = e.name + ' ' + pct.toFixed(0) + '%';
            bindSurfaceHover(seg, e.name);
            bar.appendChild(seg);

            var lg = document.createElement('div');
            lg.className = 'lg';
            lg.innerHTML =
                '<span class="sw" style="background:' +
                e.color +
                '"></span><span>' +
                e.name +
                '</span> <span class="pct">' +
                pct.toFixed(0) +
                '% · ' +
                fmtDist(e.dist) +
                '</span>';
            bindSurfaceHover(lg, e.name);
            legend.appendChild(lg);
        });
    }

    // highlight all road segments of a surface group on the map
    function highlightSurface(name) {
        clearSurfaceHighlight();
        var segs = state.surfaceSegments && state.surfaceSegments[name];
        if (!segs || !segs.length) return;
        var lg = L.layerGroup();
        var color = surfaceColor(name);
        segs.forEach(function (s) {
            L.polyline(s, { color: '#fff', weight: 11, opacity: 0.95 }).addTo(lg);
            L.polyline(s, { color: color, weight: 6, opacity: 1 }).addTo(lg);
        });
        lg.addTo(map);
        state.hoverLayer = lg;
    }
    function clearSurfaceHighlight() {
        if (state.hoverLayer) {
            map.removeLayer(state.hoverLayer);
            state.hoverLayer = null;
        }
    }
    function bindSurfaceHover(elm, name) {
        elm.addEventListener('mouseenter', function () {
            highlightSurface(name);
        });
        elm.addEventListener('mouseleave', clearSurfaceHighlight);
        // touch: press to highlight, release to clear
        elm.addEventListener(
            'touchstart',
            function () {
                highlightSurface(name);
            },
            { passive: true }
        );
        elm.addEventListener('touchend', clearSurfaceHighlight);
        elm.addEventListener('touchcancel', clearSurfaceHighlight);
    }

    // ---------- bottom sheet ----------
    // the peek: everything above the details (handle, numbers, choices, buttons)
    function peekHeight() {
        return $sheet.querySelector('.sheet-body').offsetTop;
    }
    function setPeek(on) {
        document.documentElement.style.setProperty('--peek', on ? peekHeight() + 'px' : '0px');
    }
    function setSheet(stateName) {
        $sheet.classList.remove('open', 'collapsed');
        if (stateName === 'hidden') {
            $sheet.setAttribute('aria-hidden', 'true');
            setPeek(false);
            return;
        }
        $sheet.setAttribute('aria-hidden', 'false');
        $sheet.classList.add(stateName);
        setPeek(true);
    }
    function toggleSheet() {
        if ($sheet.classList.contains('open')) setSheet('collapsed');
        else if ($sheet.classList.contains('collapsed')) setSheet('open');
    }

    // animate the sheet to a snapped state from an inline drag position
    function snapSheet(open) {
        var target = open ? 0 : collapsedTranslate();
        $sheet.style.transition = '';
        $sheet.style.transform = 'translateY(' + target + 'px)';
        setSheet(open ? 'open' : 'collapsed');
        var done = function () {
            $sheet.style.transform = '';
            $sheet.removeEventListener('transitionend', done);
        };
        $sheet.addEventListener('transitionend', done);
    }
    function collapsedTranslate() {
        return Math.max(0, $sheet.getBoundingClientRect().height - peekHeight());
    }
    // drag the sheet from anywhere except the scrolling stats body / buttons
    function initSheetDrag() {
        var drag = null;
        $sheet.addEventListener('pointerdown', function (e) {
            if ($sheet.getAttribute('aria-hidden') === 'true') return;
            if (e.target.closest('.sheet-body, button, a, input')) return; // let those work / scroll
            var collapsed = collapsedTranslate();
            drag = {
                id: e.pointerId,
                startY: e.clientY,
                startT: $sheet.classList.contains('open') ? 0 : collapsed,
                collapsed: collapsed,
                moved: false,
            };
            $sheet.classList.add('dragging');
            try {
                $sheet.setPointerCapture(e.pointerId);
            } catch (err) {
                /* ignore */
            }
        });
        $sheet.addEventListener('pointermove', function (e) {
            if (!drag || e.pointerId !== drag.id) return;
            var t = Math.min(drag.collapsed, Math.max(0, drag.startT + (e.clientY - drag.startY)));
            if (Math.abs(e.clientY - drag.startY) > 4) drag.moved = true;
            $sheet.style.transform = 'translateY(' + t + 'px)';
        });
        var end = function (e) {
            if (!drag || (e.pointerId !== undefined && e.pointerId !== drag.id)) return;
            var dy = e.clientY - drag.startY;
            var t = Math.min(drag.collapsed, Math.max(0, drag.startT + dy));
            $sheet.classList.remove('dragging');
            var open;
            if (!drag.moved) open = !$sheet.classList.contains('open'); // tap = toggle
            else open = t < drag.collapsed / 2; // snap to nearer state
            drag = null;
            snapSheet(open);
        };
        $sheet.addEventListener('pointerup', end);
        $sheet.addEventListener('pointercancel', end);
    }

    function initPlannerFold() {
        el('plannerToggle').addEventListener('click', function () {
            setPlanner(true);
            if ($sheet.classList.contains('open')) setSheet('collapsed');
        });
        // back on the map: fold the planner again if there is a route
        map.on('movestart', function () {
            if (state.lastRoute && !document.activeElement.classList.contains('stop-input')) setPlanner(false);
        });
    }

    // ---------- the route, out of the app ----------
    function gpx() {
        var r = state.lastRoute;
        if (!r) return;
        var set = activeLatLngs(),
            name = set.length ? shortName(set[0]) + ' → ' + shortName(set[set.length - 1]) : 'Route';
        var esc = function (t) {
            return t.replace(/[<>&"]/g, function (c) {
                return { '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c];
            });
        };
        var pts = r.coords
            .map(function (c) {
                return (
                    '<trkpt lat="' +
                    c[1] +
                    '" lon="' +
                    c[0] +
                    '">' +
                    (c[2] != null ? '<ele>' + c[2] + '</ele>' : '') +
                    '</trkpt>'
                );
            })
            .join('');
        var xml =
            '<?xml version="1.0" encoding="UTF-8"?><gpx version="1.1" creator="Chaos Bike Berlin" xmlns="http://www.topografix.com/GPX/1/1">' +
            '<trk><name>' +
            esc(name) +
            '</name><trkseg>' +
            pts +
            '</trkseg></trk></gpx>';
        var a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([xml], { type: 'application/gpx+xml' }));
        a.download =
            name
                .replace(/[^\w\-→ ]+/g, '')
                .replace(/ → /g, '-')
                .replace(/\s+/g, '_') + '.gpx';
        document.body.appendChild(a);
        a.click();
        setTimeout(function () {
            URL.revokeObjectURL(a.href);
            a.remove();
        }, 1000);
    }
    // inside the Android app: hand the route to Watchy Link, which takes the ride from there
    function native() {
        return window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform();
    }
    function plugin(name) {
        var C = window.Capacitor;
        return C.registerPlugin ? C.registerPlugin(name) : C.Plugins[name];
    }

    // ---------- other apps open places here (Chaos Bike as the phone's map app) ----------
    // geo:52.5,13.4  geo:0,0?q=Oranienstraße 10  geo:52.5,13.4?q=52.5,13.4(Label)
    // google.navigation:q=...&mode=b|w   shared text with a maps link or an address
    function opened(o) {
        if (!o || (!o.uri && !o.text)) return;
        var uri = o.uri || '',
            text = o.text || '',
            q = '',
            ll = null,
            label = '';
        var num = '(-?\\d{1,3}(?:\\.\\d+)?)\\s*,\\s*(-?\\d{1,3}(?:\\.\\d+)?)';
        var m;
        if (/^geo:/i.test(uri)) {
            var parts = uri.slice(4).split('?'),
                qs = parts[1] || '';
            m = new RegExp('^' + num).exec(decodeURIComponent(parts[0]));
            if (m && (+m[1] || +m[2])) ll = L.latLng(+m[1], +m[2]);
            var qm = /(?:^|&)q=([^&]*)/.exec(qs);
            if (qm) q = decodeURIComponent(qm[1].replace(/\+/g, ' '));
        } else if (/^google\.navigation:/i.test(uri)) {
            var nq = /[?:&]q=([^&]*)/.exec(uri);
            if (nq) q = decodeURIComponent(nq[1].replace(/\+/g, ' '));
            var md = /[?&]mode=(\w)/.exec(uri);
            if (md && md[1] === 'w') setMode('foot');
            if (md && md[1] === 'b' && state.mode === 'foot') setMode('chaos');
        } else {
            // shared text: coordinates in a link, else the words themselves as an address
            m = new RegExp('[@=]' + num).exec(text) || new RegExp(num).exec(text);
            q = text
                .replace(/https?:\/\/\S+/g, ' ')
                .replace(/\s+/g, ' ')
                .trim();
            if (m) {
                // coordinates in the link win; the words are only the label
                ll = L.latLng(+m[1], +m[2]);
                label = new RegExp(num).test(q) ? '' : q.slice(0, 60);
                q = '';
            }
        }
        if (q) {
            var inq = new RegExp('^' + num + '\\s*(?:\\((.*)\\))?').exec(q);
            if (inq) {
                ll = L.latLng(+inq[1], +inq[2]);
                label = inq[3] || '';
                q = '';
            }
        }
        var go = function (to, name) {
            var last = state.rows.length - 1;
            if (activeLatLngs().length >= 2) {
                // a new trip: from where you are to there
                state.rows.forEach(function (r) {
                    if (r.marker) map.removeLayer(r.marker);
                });
                state.rows = [];
                buildRows();
                last = 1;
            }
            setRow(last, to, name);
            map.setView(to, 15);
            autoStart();
        };
        if (ll && !q) {
            setPlanner(true);
            go(ll, label || 'Pin');
            if (!label) nameRow(state.rows[state.rows.length - 1], ll);
            return;
        }
        if (!q) return;
        var c = ll || state.here || map.getCenter();
        fetch(
            CONFIG.photon +
                '?q=' +
                encodeURIComponent(q) +
                '&limit=5&lang=de&lat=' +
                c.lat.toFixed(4) +
                '&lon=' +
                c.lng.toFixed(4)
        )
            .then(function (r) {
                return r.json();
            })
            .then(function (d) {
                var fs = (d && d.features) || [],
                    f = fs[0];
                // an address with a house number: the address itself, not a shop that is there
                if (/\d/.test(q))
                    for (var k = 0; k < fs.length; k++)
                        if (fs[k].properties && fs[k].properties.housenumber && !fs[k].properties.name) {
                            f = fs[k];
                            break;
                        }
                if (!f) {
                    toast('Could not find “' + q + '”');
                    return;
                }
                var lab = labelFor(f.properties || {});
                go(
                    L.latLng(f.geometry.coordinates[1], f.geometry.coordinates[0]),
                    lab.main + (lab.sub ? ', ' + lab.sub : '')
                );
            })
            .catch(function () {
                toast('No connection to the address search');
            });
    }
    function setMode(id) {
        state.mode = id;
        store.set('mode', id);
        buildModes();
    }
    function listenForOpens() {
        if (!native()) return;
        var P = plugin('Open');
        P.insets().catch(function () {});
        P.addListener('open', opened);
        P.take().then(opened, function () {});
    }

    function ride() {
        var r = state.lastRoute;
        if (!r) return;
        var set = activeLatLngs();
        var args = {
            route: JSON.stringify(
                r.coords.map(function (c) {
                    return [+c[0].toFixed(6), +c[1].toFixed(6)];
                })
            ),
            name: set.length ? shortName(set[set.length - 1]) : '',
        };
        plugin('Watchy')
            .ride(args)
            .then(
                function () {
                    toast('The ride is on the watch');
                },
                function (e) {
                    toast((e && e.message) || 'Watchy Link is not installed');
                }
            );
    }

    // ---------- alternatives selector ----------
    var ALT_LABELS = ['Best', '2nd', '3rd', '4th'];
    function buildAlts() {
        var host = el('alts');
        host.innerHTML = '';
        ALT_LABELS.forEach(function (lab, i) {
            var b = document.createElement('button');
            b.type = 'button';
            b.className = 'alt' + (i === state.altIdx ? ' active' : '');
            b.textContent = lab;
            b.addEventListener('click', function () {
                if (state.altIdx === i) return;
                state.altIdx = i;
                updateAlts();
                route();
            });
            host.appendChild(b);
        });
    }
    function updateAlts() {
        var btns = el('alts').children;
        for (var i = 0; i < btns.length; i++) btns[i].classList.toggle('active', i === state.altIdx);
    }
    function showAlts(on) {
        el('alts').classList.toggle('show', !!on);
    }

    // ---------- init ----------
    function init() {
        $stops = el('stops');
        $sheet = el('sheet');
        busyEl = document.createElement('div');
        busyEl.className = 'busy';
        document.body.appendChild(busyEl);

        initMap();
        buildRows();
        buildAlts();
        buildModes();
        // location already allowed: show where you are from the start
        if (navigator.permissions && navigator.permissions.query)
            navigator.permissions
                .query({ name: 'geolocation' })
                .then(function (p) {
                    if (p.state === 'granted')
                        follow(function (ll) {
                            if (!activeLatLngs().length) map.setView(ll, 15);
                        });
                })
                .catch(function () {});

        el('addStop').addEventListener('click', function () {
            // a new stop goes before the destination, ready to type
            var at = Math.max(1, state.rows.length - 1);
            state.rows.splice(at, 0, { latlng: null, name: '', marker: null });
            buildRows();
            state.rows[at].dom.input.focus();
        });
        // long-press the map: a stop there, where it fits best along the way (also with the planner folded)
        map.on('contextmenu', function (e) {
            if (activeLatLngs().length < 2) return addPointFromMap(e.latlng, true);
            var i = bestInsertionIndex(e.latlng);
            if (i === 0) i = 1;
            if (i === state.rows.length) i = state.rows.length - 1;
            state.rows.splice(i, 0, { latlng: null, name: '', marker: null });
            buildRows();
            setRow(i, e.latlng, 'Pin');
            nameRow(state.rows[i], e.latlng);
            toast('Stop added. Drag it to move, tap it to remove');
        });
        el('locateBtn').addEventListener('click', locate);
        el('reverseBtn').addEventListener('click', function () {
            state.rows.reverse();
            buildRows();
            refreshMarkers();
            route();
        });
        el('clearBtn').addEventListener('click', function () {
            state.rows.forEach(function (r) {
                if (r.marker) map.removeLayer(r.marker);
            });
            state.rows = [];
            buildRows();
            route();
        });
        el('textBtn').addEventListener('click', function () {
            el('moreMenu').hidden = true;
            store.set('sharp', !store.get('sharp', true));
            setTiles();
        });
        el('textBtn').textContent = store.get('sharp', true) ? 'Larger map text' : 'Sharper map';
        el('gpxBtn').addEventListener('click', function () {
            el('moreMenu').hidden = true;
            gpx();
        });
        listenForOpens();
        window.cbbOpen = opened; // for testing in a browser: cbbOpen({ uri: 'geo:0,0?q=Oranienstraße 10' })
        el('rideBtn').hidden = !native();
        el('rideBtn').parentNode.hidden = !native();
        el('moreBtn').addEventListener('click', function (e) {
            e.stopPropagation();
            el('moreMenu').hidden = !el('moreMenu').hidden;
        });
        document.addEventListener('pointerdown', function (e) {
            if (!e.target.closest('#moreMenu, #moreBtn')) el('moreMenu').hidden = true;
        });
        el('rideBtn').addEventListener('click', ride);
        window.addEventListener('resize', function () {
            if ($sheet.getAttribute('aria-hidden') === 'false') setPeek(true);
        });
        initSheetDrag(); // drag anywhere on the sheet chrome (also taps to toggle)
        initPlannerFold();
        updateSummary();

        uploadProfile().catch(function () {
            toast('Could not reach routing server');
        });
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();
