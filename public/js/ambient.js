/* Listening mode (opt-in, beta).
 *
 * While the app is open and the person has agreed, it listens for strong civic-problem words
 * ("gaddha", "manhole khula", "kachra", "awara kutte"...). When it hears one it does NOT file anything:
 * it remembers the category and the place (GPS) and gently asks "we heard about X — report it?".
 *
 * Privacy by design:
 *  - Opt-in with an explicit consent screen; the browser's own microphone indicator stays on.
 *  - Only strong keywords count (parser strict mode), so ordinary conversation does nothing.
 *  - The overheard words are never saved or sent. A reminder holds only: category, severity,
 *    a place name if one was said, the time and the GPS fix, on this phone only.
 *  - Nothing reaches the server unless the person taps "Report" or "Just flag it".
 *  - Browsers cannot listen while the page is hidden; it pauses and resumes with the screen.
 *
 * Engine: the browser's speech recognizer (Chrome sends audio to its speech service, which the consent
 * screen says plainly). The detector is isolated here so an on-device wake-word engine such as
 * Porcupine can replace it without touching the rest of the app.
 */
(function () {
  'use strict';

  const KEY = 'sadakSaathi:ambient';
  const REMINDERS_KEY = 'sadakSaathi:reminders';
  const COOLDOWN_MS = 15 * 60 * 1000;
  const MAX_PER_HOUR = 3;
  const EXPIRE_MS = 24 * 60 * 60 * 1000;
  const MOVED_METERS = 100;
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;

  let recognition = null;
  let running = false;
  let pauseCount = 0;
  let restartTimer = null;
  let restartDelay = 500;
  const lastByCategory = new Map();
  let recentTriggers = [];

  const readState = () => { try { return JSON.parse(localStorage.getItem(KEY) || '{}'); } catch (error) { return {}; } };
  const isEnabled = () => Boolean(readState().enabled);
  const native = () => (window.SadakNative ? window.SadakNative.plugin() : null);
  const supported = () => Boolean(SpeechRecognition) || Boolean(native());

  function readReminders() {
    try {
      const list = JSON.parse(localStorage.getItem(REMINDERS_KEY) || '[]');
      return (Array.isArray(list) ? list : []).filter((item) => Date.now() - Date.parse(item.heardAt) < EXPIRE_MS);
    } catch (error) { return []; }
  }
  function writeReminders(list) {
    try { localStorage.setItem(REMINDERS_KEY, JSON.stringify(list.slice(0, 10))); } catch (error) { /* storage full */ }
    window.dispatchEvent(new CustomEvent('sadak:reminders-changed'));
  }

  function distance(lat1, lng1, lat2, lng2) {
    const rad = (d) => (d * Math.PI) / 180;
    const a = Math.sin(rad(lat2 - lat1) / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lng2 - lng1) / 2) ** 2;
    return 6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function currentPosition(timeout = 8000) {
    return new Promise((resolve) => {
      if (!navigator.geolocation) return resolve(null);
      navigator.geolocation.getCurrentPosition(
        (p) => resolve({ lat: Number(p.coords.latitude.toFixed(6)), lng: Number(p.coords.longitude.toFixed(6)), accuracy: Math.round(p.coords.accuracy || 0) }),
        () => resolve(null),
        { enableHighAccuracy: true, timeout, maximumAge: 15000 },
      );
    });
  }

  // ---- detection ----------------------------------------------------------------------

  async function onHeard(text) {
    const parsed = SadakParser.parseComplaint(text, { strict: true });
    if (!parsed.categoryFound) return;
    if (parsed.description.split(/\s+/u).length < 2) return;
    const now = Date.now();
    recentTriggers = recentTriggers.filter((stamp) => now - stamp < 60 * 60 * 1000);
    if (recentTriggers.length >= MAX_PER_HOUR) return;
    if (now - (lastByCategory.get(parsed.category) || 0) < COOLDOWN_MS) return;
    lastByCategory.set(parsed.category, now);
    recentTriggers.push(now);

    // Words are dropped here: only the interpreted facts are kept.
    const position = await currentPosition();
    const reminder = {
      id: `r${now.toString(36)}`,
      category: parsed.category,
      severity: parsed.severity,
      landmark: parsed.landmark || '',
      heardAt: new Date(now).toISOString(),
      ...(position || {}),
      language: SadakVoice.getLanguage(),
    };
    writeReminders([reminder, ...readReminders()]);
    if (navigator.vibrate) navigator.vibrate([120, 60, 120]);
    window.dispatchEvent(new CustomEvent('sadak:heard', { detail: reminder }));
  }

  function start() {
    if (native()) return; // the Android service does the listening
    if (!running || recognition || pauseCount > 0 || document.hidden || !supported()) return;
    recognition = new SpeechRecognition();
    recognition.lang = SadakVoice.getLanguage();
    recognition.continuous = true;
    recognition.interimResults = false;
    recognition.onresult = (event) => {
      restartDelay = 500;
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        if (event.results[i].isFinal) onHeard(event.results[i][0].transcript).catch(() => {});
      }
    };
    recognition.onerror = (event) => {
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        disable();
        window.dispatchEvent(new CustomEvent('sadak:ambient-error', { detail: 'denied' }));
      } else if (event.error === 'network') {
        restartDelay = Math.min(restartDelay * 2, 30000);
      }
    };
    recognition.onend = () => {
      recognition = null;
      // The engine stops on its own after silence; quietly start it again.
      if (running) { window.clearTimeout(restartTimer); restartTimer = window.setTimeout(start, restartDelay); }
    };
    try { recognition.start(); } catch (error) { recognition = null; }
    window.dispatchEvent(new CustomEvent('sadak:ambient-state', { detail: { listening: true } }));
  }

  function halt() {
    window.clearTimeout(restartTimer);
    if (recognition) {
      const current = recognition;
      recognition = null;
      current.onend = null;
      try { current.stop(); } catch (error) { /* already stopped */ }
    }
  }

  async function enable() {
    const bridge = native();
    if (bridge) {
      // Android: a foreground service listens, even with the screen off, behind a visible notification.
      try {
        await bridge.start({ language: SadakVoice.getLanguage() });
      } catch (error) {
        localStorage.setItem(KEY, JSON.stringify({ enabled: false }));
        window.dispatchEvent(new CustomEvent('sadak:ambient-error', { detail: (error && error.code) || 'denied' }));
        return false;
      }
      localStorage.setItem(KEY, JSON.stringify({ enabled: true, consentedAt: new Date().toISOString(), engine: 'android' }));
      running = true;
      window.dispatchEvent(new CustomEvent('sadak:ambient-state', { detail: { listening: true } }));
      return true;
    }
    localStorage.setItem(KEY, JSON.stringify({ enabled: true, consentedAt: new Date().toISOString() }));
    running = true;
    start();
    window.dispatchEvent(new CustomEvent('sadak:ambient-state', { detail: { listening: true } }));
    return true;
  }

  function disable() {
    localStorage.setItem(KEY, JSON.stringify({ enabled: false }));
    running = false;
    const bridge = native();
    if (bridge) bridge.stop().catch(() => {});
    halt();
    window.dispatchEvent(new CustomEvent('sadak:ambient-state', { detail: { listening: false } }));
  }

  /** Android: pick up reminders the service heard while the app was closed or in the background. */
  async function syncNative() {
    const bridge = native();
    if (!bridge) return;
    let pending = [];
    try { pending = (await bridge.pending()).reminders || []; } catch (error) { return; }
    if (!pending.length) return;
    const known = new Set(readReminders().map((item) => item.id));
    const fresh = pending.filter((item) => !known.has(item.id)).map((item) => {
      const { heardAtMs, ...reminder } = item; // eslint-disable-line no-unused-vars
      return reminder;
    });
    if (fresh.length) {
      writeReminders([...fresh, ...readReminders()]);
      if (!document.hidden) window.dispatchEvent(new CustomEvent('sadak:heard', { detail: fresh[0] }));
    }
    // They now live in the app; the notification list no longer needs them.
    pending.forEach((item) => bridge.clearPending({ id: item.id }).catch(() => {}));
  }

  async function resumeNative() {
    const bridge = native();
    if (!bridge) return;
    await syncNative();
    if (!isEnabled()) return;
    try {
      const status = await bridge.status();
      if (!status.running) await bridge.start({ language: SadakVoice.getLanguage() });
      running = true;
    } catch (error) { /* permission was withdrawn: the toggle will show it as off next time */ }
  }

  // Our own microphone use (and speech output) always takes priority.
  window.addEventListener('sadak:mic-start', () => {
    pauseCount += 1;
    const bridge = native();
    if (bridge && running) bridge.hold().catch(() => {});
    halt();
  });
  window.addEventListener('sadak:mic-end', () => {
    pauseCount = Math.max(0, pauseCount - 1);
    const bridge = native();
    if (bridge && running) bridge.release().catch(() => {});
    if (pauseCount === 0 && running) { window.clearTimeout(restartTimer); restartTimer = window.setTimeout(start, 1200); }
  });
  document.addEventListener('visibilitychange', () => {
    if (native()) { if (!document.hidden) syncNative(); return; } // the service keeps listening in the background
    if (document.hidden) halt();
    else if (running) start();
  });
  // While the app is on screen on Android, notice what the service just heard.
  window.setInterval(() => { if (native() && !document.hidden) syncNative(); }, 6000);
  window.addEventListener('sadak:language-change', () => { if (running) { halt(); restartTimer = window.setTimeout(start, 400); } });

  // ---- reminders ----------------------------------------------------------------------

  function dismiss(id) { writeReminders(readReminders().filter((item) => item.id !== id)); }

  /** Has the person walked away from where it was heard? Used to ask them to check the map pin. */
  async function movedMeters(reminder) {
    if (typeof reminder.lat !== 'number') return null;
    const now = await currentPosition(6000);
    return now ? Math.round(distance(reminder.lat, reminder.lng, now.lat, now.lng)) : null;
  }

  window.SadakAmbient = {
    supported,
    isEnabled,
    enable,
    disable,
    resumeIfEnabled() {
      if (native()) { resumeNative(); return; }
      if (isEnabled() && supported()) { running = true; start(); }
    },
    isNative: () => Boolean(native()),
    reminders: readReminders,
    dismiss,
    movedMeters,
    MOVED_METERS,
    /** For tests and demos: behave as if this phrase was overheard. */
    simulateHeard: onHeard,
  };
})();
