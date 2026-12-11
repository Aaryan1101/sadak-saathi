/* Android bridge. Inside the Sadak Saathi Android app (Capacitor) `window.Capacitor` exists and the
 * native "SadakListener" plugin is available; in a normal browser none of this is active.
 *
 * The Android app ships the whole web app inside the APK, so it opens instantly and works with no
 * signal. Only `/api/...` calls leave the phone, to the server in window.SADAK_API (config.js). */
(function () {
  'use strict';

  const plugin = () => {
    const cap = window.Capacitor;
    if (!cap || typeof cap.isNativePlatform !== 'function' || !cap.isNativePlatform()) return null;
    return cap.Plugins && cap.Plugins.SadakListener ? cap.Plugins.SadakListener : null;
  };

  const ride = () => {
    const cap = window.Capacitor;
    if (!cap || typeof cap.isNativePlatform !== 'function' || !cap.isNativePlatform()) return null;
    return cap.Plugins && cap.Plugins.SadakRide ? cap.Plugins.SadakRide : null;
  };

  const api = String(window.SADAK_API || '').replace(/\/+$/, '');

  // Bundled pages are plain files, so "/status" becomes "/status.html" inside the app.
  const PAGES = ['/status', '/impact', '/admin', '/ride'];
  const page = (path) => (api && PAGES.includes(path) ? `${path}.html` : path);
  const publicOrigin = () => api || window.location.origin;

  if (api) {
    const nativeFetch = window.fetch.bind(window);
    window.fetch = (input, init) => {
      if (typeof input === 'string' && input.startsWith('/api/')) return nativeFetch(api + input, init);
      return nativeFetch(input, init);
    };
    document.addEventListener('DOMContentLoaded', () => {
      document.querySelectorAll('a[href]').forEach((link) => {
        const href = link.getAttribute('href');
        const path = href.split('?')[0];
        if (PAGES.includes(path)) link.setAttribute('href', page(path) + href.slice(path.length));
      });
    });
  }

  window.SadakNative = { available: () => Boolean(plugin()), plugin, ride, page, publicOrigin, bundled: Boolean(api) };
})();
