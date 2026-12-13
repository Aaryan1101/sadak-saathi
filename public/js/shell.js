/* App shell. The header, the dock and every tab screen are mounted once and stay mounted:
 * switching tabs only toggles [hidden] on the screens, so scroll, typed text and fetched data survive.
 * The dock pill is one element that translates between slots; it is never re-created or re-classed per tab. */
(function () {
  'use strict';

  const TABS = ['report', 'ride', 'status', 'impact'];
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const body = document.body;
  const bar = document.getElementById('tabbar');
  const links = Array.from(bar.querySelectorAll('.tab'));
  const panels = Object.fromEntries(TABS.map((name) => [name, document.getElementById(`panel-${name}`)]));
  const scrolls = {};
  let current = null;
  let animating = [];
  let params = {};

  const buzz = () => { if (navigator.vibrate) navigator.vibrate(8); };

  // ---- offline: a state of every screen, so one bar slides in and out ----
  const offlineBar = document.createElement('div');
  offlineBar.className = 'offline-bar';
  offlineBar.setAttribute('role', 'status');
  body.prepend(offlineBar);
  const syncOffline = () => {
    offlineBar.textContent = window.SadakI18n && SadakI18n.t ? SadakI18n.t('state.offline') : 'You are offline.';
    body.classList.toggle('is-offline', !navigator.onLine);
  };
  window.addEventListener('online', syncOffline);
  window.addEventListener('offline', syncOffline);
  window.addEventListener('sadak:language-change', syncOffline);
  syncOffline();

  // ---- routing: #/tab?key=value, or a plain /status, /impact, /ride path from a shared link ----
  function parse() {
    const hash = window.location.hash.replace(/^#\/?/, '');
    let name = hash.split('?')[0];
    let query = hash.includes('?') ? hash.slice(hash.indexOf('?') + 1) : '';
    if (!TABS.includes(name)) {
      name = window.location.pathname.replace(/^\/|\.html$|\/$/g, '');
      if (!TABS.includes(name)) name = 'report';
      if (!query) query = window.location.search.replace(/^\?/, '');
    }
    return { tab: name, params: Object.fromEntries(new URLSearchParams(query)) };
  }

  function finishAnimations() {
    animating.forEach((animation) => { try { animation.finish(); } catch (error) { /* already done */ } });
    animating = [];
  }

  function go(tab, query, options = {}) {
    if (!TABS.includes(tab)) tab = 'report';
    params = query || {};
    const incoming = panels[tab];
    const outgoing = current ? panels[current] : null;
    const slot = TABS.indexOf(tab);
    const search = new URLSearchParams(params).toString();
    if (!options.silent) {
      const url = `${window.location.pathname === '/' || window.location.pathname.endsWith('.html') ? window.location.pathname : '/'}#/${tab}${search ? `?${search}` : ''}`;
      // Tabs do not add history steps: the Android Back button is handled by window.SadakBack below, which returns to Report.
      window.history.replaceState(window.history.state, '', url);
    }

    if (tab === current) {
      if (options.retap) incoming.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' });
      window.dispatchEvent(new CustomEvent('sadak:route', { detail: { tab, params } }));
      return;
    }
    finishAnimations();
    const previous = current;
    if (outgoing) scrolls[previous] = outgoing.scrollTop;
    current = tab;
    body.dataset.tab = tab;
    bar.style.setProperty('--slot', String(slot));
    links.forEach((link, index) => { if (index === slot) link.setAttribute('aria-current', 'page'); else link.removeAttribute('aria-current'); });
    incoming.hidden = false;
    incoming.scrollTop = scrolls[tab] || 0;
    if (outgoing && !options.silent && !reduce) {
      // Fade-through for top-level tabs: the old screen fades out, then the new one fades in. They never overlap.
      const ease = 'cubic-bezier(.2,0,0,1)';
      const out = outgoing.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 90, easing: 'linear', fill: 'forwards' });
      const into = incoming.animate([{ opacity: 0, transform: 'scale(.98)' }, { opacity: 1, transform: 'scale(1)' }], { delay: 90, duration: 210, easing: ease, fill: 'both' });
      animating = [out, into];
      into.onfinish = () => { if (current !== previous) outgoing.hidden = true; out.cancel(); into.cancel(); animating = []; };
    } else if (outgoing) outgoing.hidden = true;
    window.dispatchEvent(new CustomEvent('sadak:route', { detail: { tab, params } }));
  }

  // Links that name a tab (the SOS chip, "Track status", the receipt button) navigate inside the shell.
  document.addEventListener('click', (event) => {
    const link = event.target.closest && event.target.closest('a[data-go], a.tab');
    if (!link || event.metaKey || event.ctrlKey || event.button !== 0) return;
    event.preventDefault();
    const url = new URL(link.getAttribute('href'), window.location.href);
    const hash = url.hash.replace(/^#\/?/, '');
    const tab = hash.split('?')[0] || 'report';
    const query = Object.fromEntries(new URLSearchParams(hash.includes('?') ? hash.slice(hash.indexOf('?') + 1) : ''));
    buzz();
    go(tab, query, { retap: link.classList.contains('tab') });
  });
  // #/login, #/signup, #/account and #/settings are full-screen pages owned by account.js; the tabs stay as they are underneath.
  const PAGES = ['login', 'signup', 'account', 'settings'];
  window.addEventListener('hashchange', () => {
    if (PAGES.includes(window.location.hash.replace(/^#\/?/, '').split('?')[0])) return;
    const route = parse();
    go(route.tab, route.params, { fromHistory: true });
  });

  // ---- swipe between tabs, only where nothing else owns the gesture ----
  const OWN_GESTURE = '.map, .leaflet-container, input, textarea, select, dialog, [role="application"], .seg';
  let start = null;
  document.addEventListener('touchstart', (event) => {
    const touch = event.touches[0];
    const blocked = event.touches.length !== 1 || (body.dataset.tab === 'report' && body.dataset.flow === '1') || document.querySelector('dialog[open]') || (event.target.closest && event.target.closest(OWN_GESTURE));
    start = blocked ? null : { x: touch.clientX, y: touch.clientY, t: Date.now() };
  }, { passive: true });
  document.addEventListener('touchend', (event) => {
    if (!start) return;
    const touch = event.changedTouches[0];
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    const quick = Date.now() - start.t < 600;
    start = null;
    if (!quick || Math.abs(dx) < 96 || Math.abs(dy) > 48 || Math.abs(dx) < Math.abs(dy) * 2.5) return;
    const next = TABS[TABS.indexOf(current) + (dx < 0 ? 1 : -1)];
    if (next) { buzz(); go(next, {}); }
  }, { passive: true });

  // ---- Back (the Android button and gesture call window.SadakBack; it returns true when the app handled it) ----
  // Screens that have something to go back to register a handler. The order is: open dialog, a page or flow step
  // (their handlers), then any other tab returns to Report. Only Report's home lets Back leave the app.
  const backHandlers = [];
  window.SadakOnBack = (handler, first) => { if (first) backHandlers.unshift(handler); else backHandlers.push(handler); };
  window.SadakBack = () => {
    const dialog = document.querySelector('dialog[open]');
    if (dialog) {
      // A live crash countdown must not be dismissed by accident; anything else just closes.
      if (dialog.id !== 'countdown-dialog') dialog.close();
      return true;
    }
    for (const handler of backHandlers) {
      try { if (handler()) return true; } catch (error) { /* a broken handler must not trap the user */ }
    }
    if (current !== 'report') { go('report', {}, { fromHistory: true }); return true; }
    return false;
  };

  window.SadakShell = { go: (tab, query) => go(tab, query), params: () => ({ ...params }), tab: () => current, TABS };

  const first = parse();
  params = first.params;
  current = first.tab;
  body.dataset.tab = current;
  TABS.forEach((name) => { panels[name].hidden = name !== current; });
  bar.style.setProperty('--slot', String(TABS.indexOf(current)));
  links.forEach((link, index) => { if (index === TABS.indexOf(current)) link.setAttribute('aria-current', 'page'); else link.removeAttribute('aria-current'); });
  window.addEventListener('DOMContentLoaded', () => window.dispatchEvent(new CustomEvent('sadak:route', { detail: { tab: current, params } })));
})();
