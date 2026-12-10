/* Registers the service worker so the app shell opens with no signal. */
(function () {
  'use strict';
  if ('serviceWorker' in navigator && window.isSecureContext && !window.SADAK_API) { // the Android app is already bundled
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    });
  }
})();
