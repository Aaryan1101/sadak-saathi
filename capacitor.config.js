'use strict';

// The Android app packs the web app inside the APK (see scripts/build-android-web.js), so it opens
// and works without a network; only /api calls go to your server (SADAK_SERVER_URL, set at build time).
module.exports = {
  appId: 'org.sadaksaathi.app',
  appName: 'Sadak Saathi',
  webDir: 'android-www',
  server: { androidScheme: 'https' },
  android: { allowMixedContent: false },
};
