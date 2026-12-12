/* Tab bar behaviour: swipe sideways to move between tabs, tap the current tab to return to the top,
 * and a light buzz on tab change. Everything still works as plain links with no script. */
(function () {
  'use strict';

  const bar = document.querySelector('.tabbar');
  if (!bar) return;
  const tabs = Array.from(bar.querySelectorAll('a.tab'));
  const current = tabs.findIndex((tab) => tab.getAttribute('aria-current') === 'page');
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const buzz = () => { if (navigator.vibrate) navigator.vibrate(8); };

  tabs.forEach((tab, index) => {
    tab.addEventListener('click', (event) => {
      if (index === current) {
        event.preventDefault();
        window.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' });
      }
      buzz();
    });
  });

  // Swipes that belong to something else (maps, text fields, tables, dialogs) never change tab.
  const OWN_GESTURE = '.map, .leaflet-container, input, textarea, select, .table-wrap, .tabs, dialog, [role="application"]';
  let start = null;

  document.addEventListener('touchstart', (event) => {
    const touch = event.touches[0];
    const blocked = event.touches.length !== 1 || document.body.classList.contains('in-flow') || document.querySelector('dialog[open]') || (event.target.closest && event.target.closest(OWN_GESTURE));
    start = blocked ? null : { x: touch.clientX, y: touch.clientY, t: Date.now() };
  }, { passive: true });

  document.addEventListener('touchend', (event) => {
    if (!start || current < 0) return;
    const touch = event.changedTouches[0];
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    const quick = Date.now() - start.t < 600;
    start = null;
    if (!quick || Math.abs(dx) < 96 || Math.abs(dy) > 48 || Math.abs(dx) < Math.abs(dy) * 2.5) return;
    const next = tabs[current + (dx < 0 ? 1 : -1)];
    if (next) { buzz(); window.location.href = next.getAttribute('href'); }
  }, { passive: true });
})();
