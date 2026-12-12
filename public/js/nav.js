/* Tab bar behaviour: swipe sideways to move between tabs, tap the current tab to return to the top,
 * and a light buzz on tab change. Everything still works as plain links with no script. */
(function () {
  'use strict';

  const bar = document.querySelector('.tabbar');
  if (!bar) return;
  // Offline is a state of every screen, not an error of one: a slim bar slides in and out.
  const offlineBar = document.createElement('div');
  offlineBar.className = 'offline-bar';
  offlineBar.setAttribute('role', 'status');
  const syncOffline = () => {
    const text = window.SadakI18n && window.SadakI18n.t ? window.SadakI18n.t('state.offline') : 'You are offline.';
    offlineBar.textContent = text;
    document.body.classList.toggle('is-offline', !navigator.onLine);
  };
  document.body.prepend(offlineBar);
  window.addEventListener('online', syncOffline);
  window.addEventListener('offline', syncOffline);
  window.addEventListener('sadak:language-change', syncOffline);
  syncOffline();

  const tabs = Array.from(bar.querySelectorAll('a.tab'));
  const current = tabs.findIndex((tab) => tab.getAttribute('aria-current') === 'page');
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const buzz = () => { if (navigator.vibrate) navigator.vibrate(8); };

  // The pill is one element that travels between equal slots. The slot it left from is remembered
  // across page loads, so the new page starts where the old one ended and slides the rest of the way.
  const root = document.documentElement;
  const pill = document.createElement('span');
  pill.className = 'dock-pill';
  pill.setAttribute('aria-hidden', 'true');
  bar.prepend(pill);
  let from = Number(sessionStorage.getItem('dock-slot'));
  if (!Number.isFinite(from) || sessionStorage.getItem('dock-slot') === null) from = current;
  pill.style.setProperty('--slot', String(Math.max(from, 0)));
  root.classList.add('has-pill');
  const dir = Number(sessionStorage.getItem('dock-dir')) || 0;
  root.style.setProperty('--dir', String(dir));
  sessionStorage.setItem('dock-slot', String(Math.max(current, 0)));
  sessionStorage.removeItem('dock-dir');
  requestAnimationFrame(() => requestAnimationFrame(() => {
    pill.classList.add('go');
    pill.style.setProperty('--slot', String(Math.max(current, 0)));
  }));

  // Leave towards the side the destination lies on: the page steps aside, then the next page slides the pill the rest of the way from where this one left it.
  function go(href, index) {
    sessionStorage.setItem('dock-dir', String(index > current ? 1 : -1));
    root.style.setProperty('--dir', String(index > current ? 1 : -1));
    if (reduce) { window.location.href = href; return; }
    root.classList.add('leaving');
    window.setTimeout(() => { window.location.href = href; }, 180);
  }

  tabs.forEach((tab, index) => {
    tab.addEventListener('click', (event) => {
      if (index === current) {
        event.preventDefault();
        window.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' });
      }
      else if (!event.defaultPrevented && !event.metaKey && !event.ctrlKey && event.button === 0) {
        event.preventDefault();
        go(tab.getAttribute('href'), index);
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
    if (next) { buzz(); go(next.getAttribute('href'), current + (dx < 0 ? 1 : -1)); }
  }, { passive: true });

  // Touch ripple: a disc grows under the finger while it is down and shrinks away when it lifts.
  const RIPPLE = '.btn, .chip-btn, .act, .prompt, .tile, .last-card, .avatar, .list-row, .sos-button, .sos-chip, .seg button, .tab, .mic-button';
  document.addEventListener('pointerdown', (event) => {
    const target = event.target.closest && event.target.closest(RIPPLE);
    if (!target || target.disabled || reduce) return;
    const box = target.getBoundingClientRect();
    const disc = document.createElement('span');
    disc.className = 'ripple';
    disc.style.left = `${event.clientX - box.left}px`;
    disc.style.top = `${event.clientY - box.top}px`;
    disc.style.setProperty('--grow', String(Math.ceil(Math.max(box.width, box.height) / 8)));
    target.append(disc);
    window.requestAnimationFrame(() => disc.classList.add('held'));
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      disc.classList.add('gone');
      window.setTimeout(() => disc.remove(), 260);
      ['pointerup', 'pointercancel', 'pointerleave'].forEach((name) => target.removeEventListener(name, release));
    };
    ['pointerup', 'pointercancel', 'pointerleave'].forEach((name) => target.addEventListener(name, release));
  }, { passive: true });
})();
