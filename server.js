'use strict';

const path = require('node:path');
const express = require('express');
const { createRouter } = require('./server/routes');
const { defaultStore } = require('./server/store');

function createApp(options = {}) {
  const app = express();

  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Referrer-Policy', 'no-referrer');
    res.set(
      'Content-Security-Policy',
      "default-src 'self'; img-src 'self' data:; media-src 'self' blob:; connect-src 'self'; script-src 'self'; style-src 'self'; base-uri 'none'; form-action 'self'",
    );
    next();
  });

  // A compressed 1 MB JPEG plus JSON overhead fits within this limit.
  app.use(express.json({ limit: '1.5mb' }));
  app.use(createRouter(options));

  // Product routes are extensionless while the screen files remain plain HTML.
  app.get(['/status', '/admin'], (req, res) => {
    res.sendFile(path.join(__dirname, 'public', `${req.path.slice(1)}.html`));
  });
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
  if (!process.env.ADMIN_PASSWORD) {
    console.warn('Warning: ADMIN_PASSWORD is not set. Using the prototype default admin123.');
  }
  if (process.env.WISPRFLOW_API_KEY) {
    console.log('Wispr Flow voice transcription is enabled.');
  }

  const port = Number(process.env.PORT) || 3000;
  const app = createApp({ store: defaultStore });
  app.listen(port, '0.0.0.0', () => {
    console.log(`Sadak Saathi is running at http://localhost:${port}`);
  });
}

module.exports = {
  createApp,
};
