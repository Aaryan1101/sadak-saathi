'use strict';

// The Android app is a native shell around the same Sadak Saathi web app, loaded from your server,
// so one deployment serves the browser, the installed PWA and the Android app.
// Set SADAK_SERVER_URL (https) before `npx cap sync android`.
const url = process.env.SADAK_SERVER_URL || '';
if (!url && process.argv.some((arg) => /^(sync|copy|update|add|build|run|open)$/.test(arg))) {
  console.error('Set SADAK_SERVER_URL=https://your-server before syncing the Android project.');
  process.exit(1);
}

module.exports = {
  appId: 'org.sadaksaathi.app',
  appName: 'Sadak Saathi',
  webDir: 'public',
  server: url ? { url, cleartext: url.startsWith('http://') } : undefined,
  android: { allowMixedContent: false },
};
