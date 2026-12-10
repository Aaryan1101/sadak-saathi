#!/usr/bin/env node
'use strict';

/**
 * Assembles the web app that is packed INTO the Android APK (android-www/): the same public/ files,
 * the shared parser, and the map library, with config.js pointing /api calls at your server.
 * The app then opens and understands speech with no network; only complaints and lookups use the server.
 */
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const out = path.join(root, 'android-www');
const server = String(process.env.SADAK_SERVER_URL || '').replace(/\/+$/, '');
if (!/^https?:\/\/[^\s/]+/.test(server)) {
  console.error('Set SADAK_SERVER_URL to your server address, e.g. https://sadak.example.org');
  process.exit(1);
}

fs.rmSync(out, { recursive: true, force: true });
fs.cpSync(path.join(root, 'public'), out, { recursive: true });
fs.cpSync(path.join(root, 'shared'), path.join(out, 'shared'), { recursive: true });
fs.cpSync(path.join(root, 'node_modules', 'leaflet', 'dist'), path.join(out, 'vendor', 'leaflet'), { recursive: true });
fs.rmSync(path.join(out, 'sw.js'), { force: true }); // the APK is its own offline cache
fs.writeFileSync(path.join(out, 'js', 'config.js'), `window.SADAK_API = ${JSON.stringify(server)};\n`);
console.log(`Built ${out} for ${server}`);
