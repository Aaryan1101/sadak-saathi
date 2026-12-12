/* The design's tokens switch on a `dark` class; follow the phone's setting before first paint. */
(function () {
  'use strict';
  const query = window.matchMedia('(prefers-color-scheme: dark)');
  const apply = () => document.documentElement.classList.toggle('dark', query.matches);
  apply();
  if (query.addEventListener) query.addEventListener('change', apply);
})();
