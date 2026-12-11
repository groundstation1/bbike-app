#!/usr/bin/env node
// Serves www/ for testing in a desktop browser, never cached: node serve-www.mjs [port]
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const www = join(fileURLToPath(new URL('.', import.meta.url)), 'www');
const port = Number(process.argv[2] || 8870);
const TYPES = {
    '.html': 'text/html',
    '.js': 'text/javascript',
    '.css': 'text/css',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
    '.brf': 'text/plain',
};
createServer(async (q, a) => {
    const path =
        normalize(decodeURIComponent(new URL(q.url, 'http://x').pathname)).replace(/^([\\/])+/, '') || 'index.html';
    try {
        const body = await readFile(join(www, path));
        a.writeHead(200, {
            'Content-Type': TYPES[extname(path)] || 'application/octet-stream',
            'Cache-Control': 'no-store',
        });
        a.end(body);
    } catch {
        a.writeHead(404).end();
    }
}).listen(port, () => console.log(`Chaos Bike on http://localhost:${port}`));
