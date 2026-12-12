'use strict';

const path = require('node:path');
const express = require('express');
const { createRouter } = require('./server/routes');
const { defaultStore } = require('./server/store');

const PAGES = ['admin'];
// The citizen app is one shell; these paths (shared links, bookmarks) open it on the matching tab.
const TABS = ['status', 'impact', 'ride'];
// Map tiles default to OpenStreetMap (fine for a pilot; its usage policy asks heavy deployments to use
// their own tile provider). Set MAP_TILE_URL to e.g. https://tiles.example.com/{z}/{x}/{y}.png.
const TILE_URL = process.env.MAP_TILE_URL || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const TILE_HOST = (() => { try { return new URL(TILE_URL.replace(/\{[a-z]\}/g, 'x')).origin; } catch (error) { return ''; } })();

function createApp(options = {}) {
  const app = express();
  const store = options.store || defaultStore.get();

  app.disable('x-powered-by');
  // Behind a load balancer or reverse proxy, set TRUST_PROXY=1 so rate limits see real client IPs.
  if (process.env.TRUST_PROXY) {
    const hops = Number(process.env.TRUST_PROXY);
    app.set('trust proxy', Number.isInteger(hops) ? hops : process.env.TRUST_PROXY);
  }


  // The Android app is served from https://localhost inside its WebView and calls /api cross-origin.
  // Only those app origins (and CORS_ORIGINS, comma separated) may; browsers on other sites may not.
  const appOrigins = new Set(['https://localhost', 'capacitor://localhost', ...String(process.env.CORS_ORIGINS || '').split(',').map((o) => o.trim()).filter(Boolean)]);
  app.use('/api', (req, res, next) => {
    const origin = req.get('origin');
    if (origin && appOrigins.has(origin)) {
      res.set('Access-Control-Allow-Origin', origin);
      res.set('Vary', 'Origin');
      res.set('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Admin-Password, X-SadakSaathi-Signature');
      res.set('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
      res.set('Access-Control-Max-Age', '600');
      if (req.method === 'OPTIONS') return res.status(204).end();
    }
    return next();
  });

  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('X-Frame-Options', 'DENY');
    res.set('Referrer-Policy', 'no-referrer');
    res.set('Permissions-Policy', 'microphone=(self), geolocation=(self), camera=(self)');
    res.set(
      'Content-Security-Policy',
      `default-src 'self'; img-src 'self' data: blob: https://tile.openstreetmap.org ${TILE_HOST}; media-src 'self' blob:; connect-src 'self'; script-src 'self'; style-src 'self'; manifest-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`,
    );
    next();
  });

  // A compressed 1 MB JPEG plus JSON overhead fits within this limit.
  // rawBody is kept so signed municipal callbacks can be verified byte-for-byte.
  app.use(
    express.json({
      limit: '1.5mb',
      verify(req, res, buffer) {
        req.rawBody = buffer.toString('utf8');
      },
    }),
  );

  const router = createRouter({ ...options, store, mapTileUrl: TILE_URL });
  app.locals.municipal = router.municipal;
  app.locals.dispatcher = router.dispatcher;
  app.locals.store = store;
  app.use(router);

  // Product routes are extensionless while the screen files remain plain HTML.
  app.get(PAGES.map((page) => `/${page}`), (req, res) => {
    res.sendFile(path.join(__dirname, 'public', `${req.path.slice(1)}.html`));
  });
  app.get(TABS.map((tab) => `/${tab}`), (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
  });
  // The page a contact opens from the alert text: /track/<view token>. The token never reaches logs or referrers.
  app.get('/track/:token', (req, res) => {
    res.set('Referrer-Policy', 'no-referrer');
    res.set('Cache-Control', 'no-store');
    res.sendFile(path.join(__dirname, 'public', 'track.html'));
  });
  // The service worker must never be cached by the browser's HTTP cache, or updates stall.
  app.get('/sw.js', (req, res) => {
    res.set('Cache-Control', 'no-cache');
    res.sendFile(path.join(__dirname, 'public', 'sw.js'));
  });
  // The parser and spoken-input helpers run in the browser too.
  app.use('/vendor/leaflet', express.static(path.join(__dirname, 'node_modules', 'leaflet', 'dist')));
  app.use('/shared', express.static(path.join(__dirname, 'shared')));
  app.use(express.static(path.join(__dirname, 'public')));

  app.use('/api', (req, res) => res.status(404).json({ error: 'API route not found.' }));

  app.use((error, req, res, next) => {
    if (error.type === 'entity.too.large') {
      return res.status(413).json({ error: 'The request is too large.' });
    }
    if (error instanceof SyntaxError && 'body' in error) {
      return res.status(400).json({ error: 'Invalid JSON request.' });
    }
    console.error(error);
    res.status(500).json({ error: 'Something went wrong.' });
  });

  return app;
}

if (require.main === module) {
  const usingDefaultPassword = !process.env.ADMIN_PASSWORD || process.env.ADMIN_PASSWORD === 'admin123';
  if (usingDefaultPassword) {
    if (process.env.NODE_ENV === 'production') {
      console.error('Refusing to start: set a strong ADMIN_PASSWORD when NODE_ENV=production.');
      process.exit(1);
    }
    console.warn('Warning: using the prototype admin password "admin123". Set ADMIN_PASSWORD before sharing this app.');
  }
  if (process.env.WISPRFLOW_API_KEY) console.log('Wispr Flow voice transcription is enabled.');

  const port = Number(process.env.PORT) || 3000;
  const app = createApp();
  if (app.locals.municipal.enabled) {
    console.log('Municipal webhook hand-off is enabled.');
    const timer = setInterval(() => app.locals.municipal.retryDue().catch(() => {}), 60 * 1000);
    timer.unref();
    app.locals.municipal.retryDue().catch(() => {});
  } else {
    console.log('No MUNICIPAL_WEBHOOK_URL set: complaints are held in the Sadak Saathi desk only.');
  }
  app.listen(port, '0.0.0.0', () => {
    console.log(`Sadak Saathi is running at http://localhost:${port}`);
  });
}

module.exports = { createApp };
