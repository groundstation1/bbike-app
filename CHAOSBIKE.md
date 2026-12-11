# Chaos Bike Berlin — Android app

A clean, mobile-first bike routing app for Berlin using the **chaos_bike_berlin**
profile. Custom lightweight UI (vanilla JS + Leaflet) that routes against the
public **brouter.de** server. Hybrid-packaged for Android with Capacitor.

The repo started as a fork of [cxberlin/brouter-web](https://github.com/cxberlin/brouter-web)
(its sources remain for reference), but the app itself is the purpose-built
frontend in **`app/`** — it does not use the brouter-web UI.

## Features (only these, by design)

-   From / To / via **stops**: type an address (Photon autocomplete), **tap the map**, or **📍 my location**
-   **Set map to location** (locate button)
-   Routes **A → B → C**; tap map to add a stop; drag a pin to move it
-   **Elevation profile**, **surface breakdown** (paved / gravel / unpaved / cobble-sett), **distance** & **estimated time**
-   Travel modes: **Chaos** (your `chaos_bike_berlin` profile), **Bike** (brouter.de `trekking`), **Fast**
    (`fastbike`), **Foot** (`hiking-mountain`, walking times). The choice is remembered
-   Address search (Photon, biased to where you are): an empty field offers _My location_ and your recent places;
    Enter takes the first hit; same-named hits close together are merged; distances from you
-   Your location as a live dot; a destination without a start starts where you are
-   Stops: **+ Stop** goes before the destination; **long-press the map** adds a stop where it fits best along
    the way (also with the planner folded); drag a pin to move it; tap a pin for _Remove_; drag the grip to reorder
-   Chaos Bike is a **map app** for other apps: `geo:` links (an address in the calendar, contacts, a chat),
    `google.navigation:` links (`mode=w` → on foot), and text shared to it ("Route there"): an address or a maps
    link with coordinates. It becomes the destination, from where you are
-   Pins are named after the street they are on (Photon reverse)
-   Once a route is shown the planner folds to one line (tap **Edit**) and the sheet peeks with distance, time,
    climbing, the four route choices and the actions; drag it up for elevation and surface
-   **Ride with the watch** (Android app only): hands the route to Watchy Link, which opens the map on the watch
    and follows the phone's GPS. the **⋯** menu saves it as GPX
-   Light and dark, after the phone's setting (the map tiles stay as they are for now)

## How it works (nothing self-hosted)

| Concern        | Service                                                                                                                                                                       |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Routing engine | public **brouter.de**                                                                                                                                                         |
| Your profile   | `profiles/chaos_bike_berlin.brf` is uploaded to brouter.de at startup as a temporary custom profile; routing uses the returned `custom_<id>` (auto re-uploaded if it expires) |
| Map tiles      | **CyclOSM**                                                                                                                                                                   |
| Address search | **Photon** (komoot)                                                                                                                                                           |

Profile is single-sourced from `../bbike/chaos_bike_berlin.ini`
(copied here as `profiles/chaos_bike_berlin.brf`).

## Source layout

```
app/                 the actual app — index.html, app.css, app.js
profiles/            chaos_bike_berlin.brf
assemble-www.mjs     builds www/ = app/ + leaflet + profile
www/                 build output (Capacitor webDir, git-ignored)
android/             Capacitor Android project
```

## Build & run

Prereqs: Node, Yarn, Android Studio (for the Android build).

```bash
yarn install        # once (pulls leaflet + capacitor)
yarn app:build      # assemble www/
```

### Test in a desktop browser

```bash
yarn app:build
node serve-www.mjs 8870      # never cached
# open http://localhost:8870, best at phone size in the dev tools
```

### Build the Android app

```bash
yarn app:sync           # assemble www/ + copy into android/  (run before building)
npx cap open android    # opens Android Studio, then press Run
```

-   App id: `de.qgarden.chaosbike`
-   Served over `https://localhost` in the WebView (secure context → geolocation works)
-   Location permission is requested on first use of the 📍 button
-   `WatchyPlugin.java` sends the route to Watchy Link: intent action `watchy.link.RIDE`, package `watchy.link`,
    extras `route` (JSON `[[lon, lat], ...]`) and `name`. Watchy Link must be installed (`watchy/android`)

## Tweaking

-   Routing host, tiles, geocoder, start position: top of `app/app.js` (`CONFIG`)
-   Profile: edit `profiles/chaos_bike_berlin.brf` (or recopy from the `.ini`), then `yarn app:sync`
-   App id / name: `capacitor.config.json`
