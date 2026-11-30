'use strict';

(() => {
  const brands = navigator.userAgentData?.brands || [];
  const isChromium = brands.some(({ brand }) => /Chromium|Chrome|Edge|Opera/.test(brand))
    || /Chrome|Chromium|Edg|Opera|SamsungBrowser/.test(navigator.userAgent);
  const supportsRefraction = isChromium
    && window.CSS?.supports('backdrop-filter', 'url(#liquid-glass)');

  document.documentElement.classList.toggle('supports-liquid-glass', Boolean(supportsRefraction));
})();
