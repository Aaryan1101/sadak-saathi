/* Anonymous funnel events (step names and timings only — never text, location or IP)
 * so the team can see whether voice completes equally well in every language. */
(function () {
  'use strict';

  const SID_KEY = 'sadakSaathi:sid';
  let startedAt = Date.now();

  function newSession() {
    const sid = `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    sessionStorage.setItem(SID_KEY, sid);
    startedAt = Date.now();
    return sid;
  }

  function sid() {
    return sessionStorage.getItem(SID_KEY) || newSession();
  }

  function event(name, extra = {}) {
    try {
      const body = JSON.stringify({ name, sid: sid(), ms: Date.now() - startedAt, ...extra });
      fetch('/api/events', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: true }).catch(() => {});
    } catch (error) {
      // Telemetry must never break the product.
    }
  }

  /** Random per-install id. It lets the server count *different* people flagging a spot; it is not tied to a name or number. */
  function deviceId() {
    let id = localStorage.getItem('sadakSaathi:device');
    if (!id) {
      id = `d${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
      localStorage.setItem('sadakSaathi:device', id);
    }
    return id;
  }

  window.SadakTrack = { newSession, event, sid, deviceId };
})();
