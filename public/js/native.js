/* Android bridge. Inside the Sadak Saathi Android app (Capacitor) `window.Capacitor` exists and the
 * native "SadakListener" plugin is available; in a normal browser none of this is active.
 * Android's WebView has no Web Speech API, so the app uses the system recogniser through the plugin
 * for the mic button, and a foreground service for always-on listening mode. */
(function () {
  'use strict';

  const plugin = () => {
    const cap = window.Capacitor;
    if (!cap || typeof cap.isNativePlatform !== 'function' || !cap.isNativePlatform()) return null;
    return cap.Plugins && cap.Plugins.SadakListener ? cap.Plugins.SadakListener : null;
  };

  window.SadakNative = {
    available: () => Boolean(plugin()),
    plugin,
  };
})();
