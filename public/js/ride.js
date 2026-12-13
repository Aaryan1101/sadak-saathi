/* Safe ride: emergency contacts, SOS, crash alert countdown, ride mode and the trip log.
 *
 * In the Android app the native "SadakRide" service does the sensing and sends the alert, and this
 * page shows what it reports. In a browser the same screen still offers SOS and the test alert,
 * but cannot watch for a crash: a web page is not allowed to sense motion in the background.
 */
(function () {
  'use strict';

  const t = (key, vars) => SadakI18n.t(key, vars);
  const $ = (id) => document.getElementById(id);
  const CONTACTS_KEY = 'sadakSaathi:contacts';
  const NAME_KEY = 'sadakSaathi:riderName';
  const LOG_KEY = 'sadakSaathi:ridelog';
  const ACTIVE_KEY = 'sadakSaathi:activeAlert';
  const MAX_CONTACTS = 3;
  const MAX_LOG = 40;

  const ride = () => (window.SadakNative ? window.SadakNative.ride() : null);
  const isNative = () => Boolean(ride());
  const read = (key, fallback) => { try { const value = JSON.parse(localStorage.getItem(key)); return value === null || value === undefined ? fallback : value; } catch (error) { return fallback; } };
  const write = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch (error) { /* storage full */ } };

  let toastTimer = null;
  function toast(message) {
    const node = $('toast');
    node.textContent = message;
    node.hidden = false;
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => { node.hidden = true; }, 4000);
  }

  // ---- contacts ------------------------------------------------------------------------------

  // Each contact has `test`: true when they are one of the people who get TEST texts. A real alert goes to everyone.
  const contacts = () => {
    const list = read(CONTACTS_KEY, []);
    if (list.length && list.every((c) => typeof c.test !== 'boolean')) list[0].test = true; // saved before this setting existed
    return list;
  };
  const testPeople = () => contacts().filter((c) => c.test === true);
  const riderName = () => (localStorage.getItem(NAME_KEY) || '').trim();
  const validPhone = (value) => /^\+?[\d\s\-()]{10,16}$/.test(value) && value.replace(/\D/g, '').length >= 10;

  function renderContacts() {
    const list = $('contact-list');
    list.replaceChildren();
    contacts().forEach((contact, index) => {
      const person = document.createElement('li');
      person.className = 'avatar';
      const face = document.createElement('button');
      face.type = 'button';
      face.className = 'face';
      face.setAttribute('aria-pressed', String(contact.test === true));
      face.setAttribute('aria-label', `${contact.name || contact.phone}: ${t('ride.testPeople')}`);
      face.addEventListener('click', () => {
        write(CONTACTS_KEY, contacts().map((c, i) => (i === index ? { ...c, test: !c.test } : c)));
        renderContacts();
        pushConfig();
      });
      face.textContent = (contact.name || contact.phone.replace(/\D/g, '').slice(-2) || '?').trim().charAt(0).toUpperCase();
      const name = document.createElement('span');
      name.className = 'name';
      name.textContent = contact.name || contact.phone;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'remove';
      remove.setAttribute('aria-label', `${t('ride.remove')} ${contact.name || contact.phone}`);
      remove.textContent = '×';
      remove.addEventListener('click', () => {
        write(CONTACTS_KEY, contacts().filter((_, i) => i !== index));
        renderContacts();
        pushConfig();
      });
      person.append(face, name, remove);
      list.append(person);
    });
    $('contact-add').hidden = contacts().length >= MAX_CONTACTS;
    $('rider-label').textContent = riderName();
    $('contact-count').textContent = t('ride.contactCount', { n: contacts().length });
    $('contact-test-hint').hidden = contacts().length === 0;
  }

  function addContact(event) {
    event.preventDefault();
    const message = $('contact-message');
    const name = $('contact-name').value.trim();
    const phone = $('contact-phone').value.trim();
    message.hidden = true;
    if (!validPhone(phone)) { message.textContent = t('ride.badPhone'); message.hidden = false; return; }
    if (contacts().some((c) => c.phone.replace(/\D/g, '').slice(-10) === phone.replace(/\D/g, '').slice(-10))) { message.textContent = t('ride.dupPhone'); message.hidden = false; return; }
    write(CONTACTS_KEY, [...contacts(), { name, phone, test: contacts().length === 0 }]);
    $('contact-name').value = '';
    $('contact-phone').value = '';
    renderContacts();
    $('contact-dialog').close();
    pushConfig();
  }

  /** Give the native service everything it needs, since it must work with the app closed. */
  async function pushConfig() {
    const bridge = ride();
    if (!bridge) return;
    try {
      await bridge.configure({
        serverUrl: window.SADAK_API || window.location.origin,
        deviceId: SadakTrack.deviceId(),
        name: riderName(),
        language: SadakVoice.getLanguage(),
        contacts: contacts(),
        potholeDemo: Boolean(window.SadakAccount && SadakAccount.user() && SadakAccount.user().settings.potholeDemo),
        lenientCrash: Boolean(window.SadakAccount && SadakAccount.user() && SadakAccount.user().settings.lenientCrash),
      });
    } catch (error) { toast(t('ride.configFailed')); }
  }

  // ---- trip log (kept on the phone) ------------------------------------------------------------

  const log = () => read(LOG_KEY, []);
  function addLog(kind, extra = {}) {
    write(LOG_KEY, [{ t: new Date().toISOString(), kind, ...extra }, ...log()].slice(0, MAX_LOG));
    renderLog();
  }

  const when = (entry) => new Date(entry.t).toLocaleString(SadakVoice.getLanguage(), { hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short' });

  function describe(entry) {
    const where = typeof entry.lat === 'number' ? ` (${entry.lat.toFixed(4)}, ${entry.lng.toFixed(4)})` : '';
    switch (entry.kind) {
      case 'bump': return `${t('ride.log.bump', { level: t(`ride.level${entry.strength || 1}`) })}${where}`;
      case 'pothole': return t('ride.log.pothole');
      case 'hazard': return t('ride.log.hazard', { category: t(`cat.${entry.category}`) || entry.category, m: entry.metres });
      case 'alert': return `${t(entry.test ? 'ride.log.test' : 'ride.log.alert')}${where}`;
      case 'safe': return t('ride.log.safe');
      case 'cancelled': return t('ride.log.cancelled');
      case 'ride': return t(entry.on ? 'ride.log.rideOn' : 'ride.log.rideOff');
      default: return '';
    }
  }

  function renderLog() {
    const list = $('log-list');
    list.replaceChildren();
    log().forEach((entry) => {
      const item = document.createElement('li');
      item.className = 'log-row';
      const left = document.createElement('div');
      left.className = 'flex items-center gap-gutter-sm min-w-0';
      const quiet = entry.kind === 'ride' || entry.kind === 'safe' || entry.kind === 'cancelled';
      const icon = document.createElement('span');
      icon.className = `material-symbols-outlined text-title-lg ${quiet ? 'tx-var' : 'tx-pri'}`;
      icon.setAttribute('aria-hidden', 'true');
      icon.textContent = quiet ? 'play_circle' : 'warning';
      const text = document.createElement('span');
      text.className = `font-body text-body-md ${quiet ? 'tx-var' : 'tx-on'}`;
      text.textContent = describe(entry);
      left.append(icon, text);
      const time = document.createElement('time');
      time.className = 'font-mono text-mono-sm tx-var tabular-nums shrink-0';
      time.dateTime = entry.t;
      time.textContent = when(entry);
      item.append(left, time);
      list.append(item);
    });
    $('log-empty').hidden = log().length > 0;
    $('log-share').hidden = $('log-clear').hidden = log().length === 0;
  }

  async function shareLog() {
    const text = [`Sadak Saathi — ${t('ride.log')}`, ...log().map((entry) => `${describe(entry)}, ${when(entry)}`)].join('\n');
    if (navigator.share) { try { await navigator.share({ text }); return; } catch (error) { /* cancelled */ } }
    try { await navigator.clipboard.writeText(text); toast(t('ride.copied')); } catch (error) { toast(text.slice(0, 200)); }
  }

  // ---- countdown dialog --------------------------------------------------------------------------

  let smsCount = 0; // contacts the phone texted by itself for the alert in progress
  let webCountdown = null; // browser-only countdown
  let voiceHandle = null;

  function showCountdown(kind, seconds) {
    const dialog = $('countdown-dialog');
    $('countdown-title').textContent = t(`ride.cd.${kind}`);
    $('countdown-number').textContent = String(seconds);
    $('countdown-text').textContent = t(kind === 'test' ? 'ride.cd.testText' : 'ride.cd.text');
    if (!dialog.open) { dialog.showModal(); listenForFine(true); }
  }

  function hideCountdown() {
    keepListening = false;
    stopVoice();
    const dialog = $('countdown-dialog');
    if (dialog.open) dialog.close();
  }

  function stopVoice() {
    if (voiceHandle) { try { voiceHandle.stop(); } catch (error) { /* done */ } voiceHandle = null; }
    $('countdown-voice').disabled = false;
  }

  /**
   * Voice cancel is best effort: an alarm is loud. The button and the notification are the sure way.
   * The mic opens by itself when the countdown appears and keeps listening until it closes, so nobody has to press anything.
   */
  let keepListening = false;
  let listenErrors = 0;
  function listenForFine(auto) {
    if (auto === true) { keepListening = true; listenErrors = 0; }
    stopVoice();
    $('countdown-voice').disabled = true;
    const again = () => {
      if (!keepListening || !$('countdown-dialog').open || listenErrors >= 6) return;
      window.setTimeout(() => { if (keepListening && $('countdown-dialog').open && !voiceHandle) listenForFine(); }, 350);
    };
    try {
      voiceHandle = SadakVoice.startRecognition({
        noDialog: true,
        onStatus() {},
        onText() {},
        onEnd(text) {
          voiceHandle = null;
          $('countdown-voice').disabled = false;
          const said = SadakSpoken.safetyIntent(text);
          if (said === 'fine') imOk();
          else if (said === 'help') sendNow();
          else again();
        },
        onError(code) {
          voiceHandle = null;
          $('countdown-voice').disabled = false;
          if (/denied|not-allowed|unsupported/.test(String(code))) { keepListening = false; return; }
          listenErrors += 1;
          again();
        },
      });
    } catch (error) { $('countdown-voice').disabled = false; keepListening = false; toast(t('say.unsupported')); }
  }

  function imOk() {
    hideCountdown();
    if (webCountdown) { window.clearInterval(webCountdown.timer); webCountdown = null; navigator.vibrate && navigator.vibrate(0); addLog('cancelled'); return; }
    if (isNative()) ride().cancelCountdown().catch(() => {});
  }

  function sendNow() {
    if (webCountdown) { webCountdown.left = 0; tickWeb(); return; }
    // Native: shorten by cancelling and re-raising an SOS (which has its own short countdown).
    if (isNative()) { ride().cancelCountdown().then(() => ride().sos()).catch(() => {}); }
  }

  // ---- alert panel -----------------------------------------------------------------------------------

  function smsLink(kind, where) {
    const numbers = contacts().map((c) => c.phone.replace(/[^\d+]/g, '')).join(',');
    const maps = `https://maps.google.com/?q=${where.lat},${where.lng}`;
    const who = riderName();
    const body = kind === 'crash'
      ? `सड़क साथी: ${who ? `${who} का` : 'मेरा'} एक्सीडेंट हुआ हो सकता है। लोकेशन: ${maps} | Sadak Saathi: ${who || 'I'} may have been in a road accident. Location: ${maps}`
      : `सड़क साथी: ${who ? `${who} को` : 'मुझे'} मदद चाहिए। लोकेशन: ${maps} | Sadak Saathi: ${who || 'I'} need${who ? 's' : ''} help. Location: ${maps}`;
    return `sms:${numbers}?body=${encodeURIComponent(body)}`;
  }

  function showAlert({ kind, dispatch, trackUrl, where }) {
    const panel = $('alert-panel');
    panel.hidden = false;
    const test = kind === 'test';
    $('alert-title').textContent = t(test ? 'ride.alertTest' : 'ride.alertOut');
    const relayed = dispatch === 'queued';
    const text = $('alert-text');
    const texted = smsCount > 0;
    text.className = `notice ${test || relayed || texted ? 'ok' : 'warn'}`;
    text.textContent = test ? t(texted ? 'ride.alertTestTexted' : 'ride.alertTestText', { n: smsCount }) : texted ? t('ride.alertTexted', { n: smsCount }) : relayed ? t('ride.alertRelayed') : t('ride.alertNoRelay');
    const sms = $('alert-sms');
    sms.hidden = test || relayed || texted || !where || !contacts().length;
    if (!sms.hidden) sms.href = smsLink(kind, where);
    smsCount = 0;
    const share = $('alert-share');
    share.hidden = !trackUrl || test;
    share.dataset.url = trackUrl || '';
    panel.scrollIntoView({ block: 'start' });
  }

  async function shareLive() {
    const url = $('alert-share').dataset.url;
    const text = `${t('ride.shareText')} ${url}`;
    if (navigator.share) { try { await navigator.share({ text }); return; } catch (error) { /* cancelled */ } }
    window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank', 'noopener');
  }

  // ---- browser-only alert path (the Android app does all of this natively) ---------------------------

  let watch = null;

  function position() {
    return new Promise((resolve) => {
      if (!navigator.geolocation) return resolve(null);
      navigator.geolocation.getCurrentPosition(
        (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy, speedKmh: p.coords.speed ? p.coords.speed * 3.6 : 0 }),
        () => resolve(null),
        { enableHighAccuracy: true, timeout: 10000, maximumAge: 10000 },
      );
    });
  }

  async function postJson(path, body) {
    const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const data = await response.json().catch(() => ({}));
    return { ok: response.ok, status: response.status, data };
  }

  async function webSend(kind) {
    const where = await position();
    if (!where) { toast(t('ride.noLocation')); return; }
    const result = await postJson('/api/safety/alerts', {
      kind, deviceId: SadakTrack.deviceId(), lat: where.lat, lng: where.lng, accuracy: where.accuracy, speedKmh: where.speedKmh,
      name: riderName(), language: SadakVoice.getLanguage(), contacts: contacts(),
    });
    if (!result.ok) {
      toast(result.data.error || t('err.network'));
      if (kind !== 'test') showAlert({ kind, dispatch: 'failed', trackUrl: '', where });
      return;
    }
    const alert = { id: result.data.id, ownerToken: result.data.ownerToken, viewToken: result.data.viewToken, kind };
    write(ACTIVE_KEY, alert);
    addLog('alert', { test: kind === 'test', lat: where.lat, lng: where.lng });
    showAlert({ kind, dispatch: result.data.dispatch, trackUrl: result.data.trackUrl, where });
    if (watch) navigator.geolocation.clearWatch(watch);
    let lastSent = 0;
    if (navigator.geolocation) {
      watch = navigator.geolocation.watchPosition((p) => {
        if (Date.now() - lastSent < 10000) return;
        lastSent = Date.now();
        postJson(`/api/safety/alerts/${alert.id}/location`, { ownerToken: alert.ownerToken, lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy, speedKmh: p.coords.speed ? p.coords.speed * 3.6 : 0 }).catch(() => {});
      }, () => {}, { enableHighAccuracy: true, maximumAge: 5000 });
    }
  }

  function tickWeb() {
    if (!webCountdown) return;
    $('countdown-number').textContent = String(Math.max(0, webCountdown.left));
    if (webCountdown.left <= 0) {
      const { kind } = webCountdown;
      window.clearInterval(webCountdown.timer);
      webCountdown = null;
      hideCountdown();
      navigator.vibrate && navigator.vibrate(0);
      webSend(kind);
      return;
    }
    webCountdown.left -= 1;
  }

  function startWeb(kind) {
    if (!contacts().length) { toast(t('ride.needContact')); return; }
    if (webCountdown) return;
    const seconds = kind === 'test' ? 8 : 5;
    webCountdown = { kind, left: seconds, timer: window.setInterval(tickWeb, 1000) };
    showCountdown(kind, seconds);
    navigator.vibrate && navigator.vibrate([400, 200, 400, 200, 400]);
    SadakVoice.speak(t('ride.cd.spoken'));
  }

  async function markSafe() {
    if (isNative()) { try { await ride().markSafe(); } catch (error) { /* no active alert */ } return; }
    const active = read(ACTIVE_KEY, null);
    if (active) {
      postJson(`/api/safety/alerts/${active.id}/resolve`, { ownerToken: active.ownerToken, viewToken: active.viewToken, outcome: 'safe' }).catch(() => {});
      localStorage.removeItem(ACTIVE_KEY);
    }
    if (watch) { navigator.geolocation.clearWatch(watch); watch = null; }
    $('alert-panel').hidden = true;
    addLog('safe');
    toast(t('ride.safeThanks'));
  }

  // ---- buttons ------------------------------------------------------------------------------------

  async function requestHelp(kind) {
    if (!contacts().length) { toast(t('ride.needContact')); $('contact-name').focus(); return; }
    if (kind === 'test' && !testPeople().length) { toast(t('ride.pickTest')); return; }
    if (isNative()) {
      await pushConfig();
      try { await (kind === 'test' ? ride().simulateCrash() : ride().sos()); } catch (error) { toast(error.message || t('ride.nativeFailed')); }
      return;
    }
    startWeb(kind);
  }

  function voiceSos() {
    const heard = $('voice-heard');
    try {
      SadakVoice.startRecognition({
        onStatus() {},
        onText(text) { heard.hidden = false; heard.textContent = text; },
        onEnd(text) {
          if (SadakSpoken.safetyIntent(text) === 'help') requestHelp('sos');
          else { heard.hidden = false; heard.textContent = text ? t('ride.notUnderstood', { text }) : t('say.noSpeech'); }
        },
        onError() { toast(t('say.denied')); },
      });
    } catch (error) { toast(t('say.unsupported')); }
  }

  // ---- ride mode (Android app) ---------------------------------------------------------------------

  let rideOn = false;
  function renderRide(on) {
    rideOn = on;
    $('ride-toggle').checked = on;
    $('watch-text').textContent = t(on ? 'ride.watchOn' : 'ride.watchOff');
    const status = $('ride-status');
    status.hidden = !on;
    status.className = 'font-label text-label-md tx-var';
    status.textContent = t('ride.on');
  }

  async function toggleRide(event) {
    const bridge = ride();
    if (!bridge) { event.target.checked = false; return; }
    if (event.target.checked) {
      const account = window.SadakAccount && SadakAccount.user();
      if (account && account.settings.crashWatch === false) { event.target.checked = false; toast(t('set.crashOff')); return; }
      if (!contacts().length) { event.target.checked = false; toast(t('ride.needContact')); $('contact-name').focus(); return; }
      await pushConfig();
      try { await bridge.start(); renderRide(true); addLog('ride', { on: true }); }
      catch (error) { renderRide(false); toast(error.code === 'denied' ? t('ride.locDenied') : (error.message || t('ride.nativeFailed'))); }
    } else {
      try { await bridge.stop(); } catch (error) { /* already stopped */ }
      renderRide(false);
      addLog('ride', { on: false });
    }
  }

  function wireNativeEvents() {
    const bridge = ride();
    if (!bridge) return;
    bridge.addListener('countdown', (data) => showCountdown(data.kind, data.secondsLeft));
    bridge.addListener('countdownEnd', () => { hideCountdown(); addLog('cancelled'); });
    bridge.addListener('smsSent', (data) => { smsCount = data.count || 0; });
    bridge.addListener('alert', async (data) => {
      hideCountdown();
      const where = await position();
      addLog('alert', { test: data.kind === 'test', ...(where ? { lat: where.lat, lng: where.lng } : {}) });
      showAlert({ kind: data.kind, dispatch: data.dispatch, trackUrl: data.trackUrl, where });
    });
    bridge.addListener('alertFailed', async (data) => {
      hideCountdown();
      const where = await position();
      showAlert({ kind: 'crash', dispatch: 'failed', trackUrl: '', where });
      toast(t(`ride.fail.${data.reason}`) || t('ride.nativeFailed'));
    });
    bridge.addListener('alertClosed', () => { $('alert-panel').hidden = true; addLog('safe'); });
    bridge.addListener('rideState', (data) => renderRide(Boolean(data.running)));
    bridge.addListener('pothole', () => addLog('pothole'));
    bridge.addListener('bump', (data) => addLog('bump', { strength: data.strength }));
    bridge.addListener('hazard', (data) => addLog('hazard', { category: data.category, metres: data.metres }));
    bridge.status().then((status) => renderRide(Boolean(status.running))).catch(() => {});
  }

  // ---- start up -------------------------------------------------------------------------------------

  document.addEventListener('DOMContentLoaded', () => {
    $('rider-name').value = riderName();
    $('rider-name').addEventListener('change', (event) => { localStorage.setItem(NAME_KEY, event.target.value.trim()); renderContacts(); pushConfig(); });
    $('contact-form').addEventListener('submit', addContact);
    $('contact-add').addEventListener('click', () => { $('contact-message').hidden = true; $('contact-dialog').showModal(); $('contact-name').focus(); });
    $('contact-cancel').addEventListener('click', () => $('contact-dialog').close());
    $('test-crash').addEventListener('click', () => requestHelp('test'));
    $('voice-sos').addEventListener('click', voiceSos);
    $('countdown-ok').addEventListener('click', imOk);
    $('countdown-now').addEventListener('click', sendNow);
    $('countdown-voice').addEventListener('click', () => listenForFine(true));
    $('countdown-dialog').addEventListener('cancel', (event) => event.preventDefault()); // Escape must not hide a live alarm
    $('alert-safe').addEventListener('click', markSafe);
    $('alert-share').addEventListener('click', shareLive);
    $('log-share').addEventListener('click', shareLog);
    $('log-clear').addEventListener('click', () => { write(LOG_KEY, []); renderLog(); });
    $('ride-toggle').addEventListener('change', toggleRide);
    window.addEventListener('sadak:account', () => pushConfig());
    window.addEventListener('sadak:language-change', () => { renderContacts(); renderLog(); renderRide(rideOn); pushConfig(); });

    $('browser-only').hidden = isNative();
    $('ride-toggle').disabled = !isNative();
    renderContacts();
    renderLog();
    renderRide(false);
    pushConfig();
    wireNativeEvents();
    const active = read(ACTIVE_KEY, null);
    if (active && !isNative()) showAlert({ kind: active.kind, dispatch: 'queued', trackUrl: '', where: null });
  });
})();
