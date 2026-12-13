/* Sadak Saathi: the voice-first reporting flow.
 *
 *   tap mic -> speak -> (one follow-up only if something is missing) -> confirm -> complaint number
 *
 * The same parser used by the server runs here, so understanding is instant and works
 * offline. Every prompt the app speaks is also shown on screen.
 */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const t = (key, vars) => SadakI18n.t(key, vars);
  const SEVERITIES = ['Low', 'Normal', 'High', 'Urgent'];
  const CONTACT_KEY = 'sadakSaathi:contact';
  const VIEWS = ['home', 'category', 'landmark', 'confirm', 'done'];

  let draft = null;
  let loc = { state: 'idle' };
  let locPromise = Promise.resolve();
  let photo = '';
  let listening = null;
  let submitting = false;
  let currentView = 'home';
  let attemptVoice = false; // true once the person has used the mic in this attempt
  let lastResult = null;
  let queuedLocalId = '';
  let nearby = [];
  let toastTimer = null;
  let installPrompt = null;
  let picker = null;
  let pinSource = 'gps';
  let activeReminder = null;

  // ---- small helpers ----------------------------------------------------------------

  function toast(message) {
    const node = $('toast');
    node.textContent = message;
    node.hidden = false;
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => { node.hidden = true; }, 3500);
  }

  function setNotice(node, message, kind) {
    node.hidden = !message;
    node.textContent = message || '';
    node.className = `notice${kind ? ` ${kind}` : ''}`;
  }

  const wait = (ms) => new Promise((resolve) => window.setTimeout(resolve, ms));

  const statusHref = (id) => `/#/status?id=${encodeURIComponent(id)}`;

  function renderLast() {
    const card = $('last-card');
    const item = window.SadakMine ? SadakMine.list()[0] : null;
    card.hidden = !item;
    if (!item) return;
    card.href = statusHref(item.id);
    $('last-link').href = statusHref(item.id);
    $('last-id').textContent = item.id;
    $('last-what').textContent = t(`cat.${item.category}`);
    const status = item.status || 'Pending';
    $('last-status').textContent = t(`status.${status}`);
    $('last-status').className = `badge ${status.replace(/\s+/g, '-')}`;
  }

  function show(view, push = true) {
    const previous = currentView;
    const forward = VIEWS.indexOf(view) >= VIEWS.indexOf(previous);
    currentView = view;
    if (view === 'home') renderLast();
    document.body.classList.toggle('confirming', view === 'confirm');
    VIEWS.forEach((name) => { $(`view-${name}`).hidden = name !== view; });
    $('confirm-actions').hidden = view !== 'confirm';
    document.body.dataset.flow = view === 'home' ? '' : '1';
    if (push && view !== 'home') window.history.pushState({ view }, '');
    $('panel-report').scrollTop = 0;
    if (previous && previous !== view) {
      const entering = $(`view-${view}`);
      entering.style.setProperty('--step-dir', forward ? '1' : '-1');
      entering.classList.remove('step-in');
      void entering.offsetWidth;
      entering.classList.add('step-in');
    }
  }

  // A step reached by a deep link or a reload has nothing behind it: "Back" then means home, never leaving the app.
  function goBack() {
    if (window.history.state && window.history.state.view) window.history.back();
    else show('home', false);
  }

  // Leaving the Report tab from the receipt means that report is finished: the tab is clean when you come back.
  window.addEventListener('sadak:route', (event) => { if (event.detail.tab !== 'report' && currentView === 'done') show('home', false); });

  // Android Back (see shell.js): close the typing box, or step back inside the report flow.
  if (window.SadakOnBack) {
    window.SadakOnBack(() => {
      if (document.body.dataset.tab !== 'report') return false;
      if (currentView !== 'home') { stopListening(); goBack(); return true; }
      if (!$('type-form').hidden) { $('type-form').hidden = true; setNotice($('home-message'), ''); return true; }
      return false;
    });
  }

  window.addEventListener('popstate', (event) => {
    // Back onto another tab's entry is the shell's business; the report flow keeps whatever step it was on.
    if (event.state && event.state.tab && event.state.tab !== 'report') return;
    stopListening();
    const view = event.state && event.state.view;
    // Back from the receipt returns home; back from any step returns to the previous step or home.
    if (view && view !== 'done' && draft && VIEWS.includes(view)) show(view, false);
    else show('home', false);
  });

  function stopListening() {
    if (listening) { try { listening.stop(); } catch (error) { /* already stopped */ } }
    listening = null;
    document.querySelectorAll('[aria-pressed][id$="mic"], #c-say').forEach((button) => {
      button.classList.remove('is-listening');
      button.setAttribute('aria-pressed', 'false');
    });
    setMicCaption('idle');
  }

  let micClock = 0;
  function setMicCaption(state) {
    const caption = $('mic-caption');
    caption.dataset.state = state;
    const stage = document.querySelector('.stage');
    if (stage) { stage.dataset.state = state; stage.classList.toggle('is-listening', state === 'listening'); }
    caption.textContent = state === 'listening' ? t('mic.listening') : state === 'working' ? t('mic.working') : t('mic.start');
    // A running clock while listening, as on any recorder, so a quiet moment never looks like a frozen app.
    window.clearInterval(micClock);
    if (state === 'listening') {
      const began = Date.now();
      micClock = window.setInterval(() => {
        const seconds = Math.floor((Date.now() - began) / 1000);
        caption.textContent = `${t('mic.listening')}  ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
      }, 500);
    }
    $('mic').classList.toggle('is-listening', state === 'listening');
    $('mic').setAttribute('aria-pressed', String(state === 'listening'));
  }

  // ---- location ---------------------------------------------------------------------

  function locate(force = false) {
    if (loc.state === 'ok' && !force) return locPromise;
    if (loc.state === 'finding') return locPromise;
    if (!navigator.geolocation) {
      loc = { state: 'unsupported' };
      renderLocation();
      return Promise.resolve();
    }
    loc = { state: 'finding' };
    renderLocation();
    locPromise = new Promise((resolve) => {
      navigator.geolocation.getCurrentPosition(
        (position) => {
          loc = {
            state: 'ok',
            lat: Number(position.coords.latitude.toFixed(6)),
            lng: Number(position.coords.longitude.toFixed(6)),
            accuracy: Math.round(position.coords.accuracy || 0),
          };
          pinSource = 'gps';
          renderLocation();
          syncMap();
          onLocationReady();
          resolve();
        },
        (error) => {
          loc = { state: error.code === 1 ? 'denied' : 'failed' };
          renderLocation();
          resolve();
        },
        { enableHighAccuracy: true, timeout: 12000, maximumAge: 30000 },
      );
    });
    return locPromise;
  }

  function renderLocation() {
    const line = $('c-gps');
    const retry = $('c-gps-retry');
    if (!line) return;
    const map = {
      idle: ['gps.finding', ''],
      finding: ['gps.finding', ''],
      denied: ['gps.denied', 'warn'],
      failed: ['gps.failed', 'warn'],
      unsupported: ['gps.unsupported', 'warn'],
    };
    if (loc.state === 'ok') {
      const weak = loc.accuracy > 100;
      line.textContent = t(weak ? 'gps.weak' : 'gps.found', { m: loc.accuracy });
    } else {
      const [key, kind] = map[loc.state] || map.idle;
      line.textContent = t(key);
    }
    retry.hidden = !['denied', 'failed'].includes(loc.state);
  }

  async function ensurePicker() {
    if (picker || !SadakMap.available()) return picker;
    picker = await SadakMap.picker($('c-map'), {
      onChange({ lat, lng }) {
        // Manual placement always wins over GPS (the person may have moved away from the spot).
        loc = { state: 'ok', lat, lng, accuracy: 0 };
        pinSource = 'map';
        $('c-gps').textContent = t('map.manual');
        $('c-gps-retry').hidden = true;
        checkDuplicates();
      },
    });
    return picker;
  }

  function syncMap() {
    if (picker && loc.state === 'ok' && pinSource !== 'map') picker.set(loc.lat, loc.lng, loc.accuracy);
    if (picker && loc.state === 'ok' && pinSource === 'map') picker.set(loc.lat, loc.lng, 0);
  }

  function onLocationReady() {
    // GPS arrived while we were asking for a landmark: no need to ask any more.
    if (currentView === 'landmark') { stopListening(); goConfirm(); return; }
    if (currentView === 'confirm') checkDuplicates();
  }

  // ---- voice entry ------------------------------------------------------------------

  function openTypeForm(message, prefill) {
    $('type-form').hidden = false;
    if (message) setNotice($('home-message'), message, 'warn');
    if (prefill !== undefined) $('type-input').value = prefill;
    $('type-input').focus({ preventScroll: true });
    $('panel-report').scrollTop = 0;
  }

  function micFailure(error) {
    stopListening();
    SadakTrack.event('voice_error', { lang: SadakVoice.getLanguage() });
    const kind = SadakVoice.errorKind(error);
    const key = { denied: 'say.denied', network: 'say.network', unsupported: 'say.unsupported' }[kind] || 'say.error';
    // An unclassified failure shows its code (Android's recogniser error number) so it can be reported and fixed.
    const code = typeof error === 'string' ? error : (error && (error.code || error.message)) || '';
    openTypeForm(kind === 'error' && code && code !== 'error' ? `${t(key)} (${code})` : t(key));
    SadakVoice.speak(t(key));
  }

  function startVoice() {
    if (listening) { listening.stop(); return; }
    setNotice($('home-message'), '');
    if (!SadakVoice.supported) { openTypeForm(t('say.unsupported')); return; }
    if (!attemptVoice) SadakTrack.newSession();
    attemptVoice = true;
    SadakTrack.event('voice_start', { lang: SadakVoice.getLanguage(), provider: SadakVoice.getProvider() });
    $('live-transcript').textContent = '…';
    setMicCaption('listening');
    // On Android the microphone permission dialog must not collide with the location one: find the spot after speaking.
    if (!(window.SadakNative && SadakNative.available())) locate();

    try {
      listening = SadakVoice.startRecognition({
        onStatus(text) { $('live-transcript').textContent = text; },
        onText(text) { $('live-transcript').textContent = text; $('type-input').value = text; },
        onEnd(text) {
          listening = null;
          if (!text) {
            setMicCaption('idle');
            $('live-transcript').textContent = t('mic.ready');
            setNotice($('home-message'), t('say.noSpeech'), 'warn');
            SadakVoice.speak(t('say.noSpeech'));
            return;
          }
          setMicCaption('working');
          processText(text, 'voice');
        },
        onError: micFailure,
      });
    } catch (error) {
      micFailure(error);
    }
  }

  function processText(text, mode) {
    const parsed = SadakParser.parseComplaint(text);
    const wordCount = parsed.description.split(/\s+/u).filter(Boolean).length;
    // Only a one-word mumble is too little to act on. Anything longer is a real complaint:
    // if no keyword matched we ask the problem type once, and "Other" is always an answer,
    // so nobody is ever refused for not using a particular word.
    if (wordCount < 2 && !parsed.categoryFound) {
      setMicCaption('idle');
      openTypeForm(t('say.tooShort'), text);
      SadakVoice.speak(t('say.tooShort'));
      return;
    }
    if (mode === 'voice') {
      SadakTrack.event('voice_text');
    } else {
      if (!attemptVoice) SadakTrack.newSession();
      SadakTrack.event('text_fallback', { lang: SadakVoice.getLanguage(), provider: 'text' });
    }
    draft = {
      ...parsed,
      transcript: parsed.description,
      inputMode: mode,
      provider: mode === 'text' ? 'text' : SadakVoice.getProvider(),
    };
    locate();
    nextStep();
  }

  /** Decide the single next thing: ask about the problem type, ask for a landmark, or confirm. */
  async function nextStep() {
    if (!draft.categoryFound) { askCategory(); return; }
    if (!draft.landmark && loc.state === 'finding') {
      setMicCaption('working');
      await Promise.race([locPromise, wait(4500)]);
    }
    if (!draft.landmark && loc.state !== 'ok') { askLandmark(); return; }
    goConfirm();
  }

  // ---- follow-up questions ------------------------------------------------------------

  function listenForAnswer({ micId, onAnswer }) {
    const button = $(micId);
    if (listening) { listening.stop(); return; }
    if (!SadakVoice.supported) return;
    button.classList.add('is-listening');
    button.setAttribute('aria-pressed', 'true');
    try {
      listening = SadakVoice.startRecognition({
        onStatus() {},
        onText() {},
        onEnd(text) {
          listening = null;
          button.classList.remove('is-listening');
          button.setAttribute('aria-pressed', 'false');
          if (text) onAnswer(text);
        },
        onError(error) {
          stopListening();
          const kind = SadakVoice.errorKind(error);
          if (kind === 'denied') toast(t('say.denied'));
        },
      });
    } catch (error) {
      stopListening();
    }
  }

  async function askThenListen(spoken, micId, onAnswer) {
    // Speak first, listen after, so the microphone never hears the app's own voice.
    const spokeAloud = await SadakVoice.speak(spoken);
    if (spokeAloud && attemptVoice && SadakVoice.supported && !listening && (currentView === 'category' || currentView === 'landmark')) {
      listenForAnswer({ micId, onAnswer });
    }
  }

  let categoryRetries = 0;
  function askCategory() {
    SadakTrack.event('followup');
    setMicCaption('idle');
    $('category-heard').textContent = `"${draft.transcript}"`;
    $('category-tiles').querySelectorAll('[data-category]').forEach((tile) => tile.setAttribute('aria-pressed', 'false'));
    $('category-next').disabled = true;
    $('category-next').querySelector('span').textContent = t(draft.landmark || loc.state === 'ok' ? 'ask.review' : 'ask.next');
    setNotice($('category-message'), '');
    show('category');
    askThenListen(t('ask.categorySpoken'), 'category-mic', answerCategory);
  }

  function answerCategory(text) {
    const parsed = SadakParser.parseComplaint(text);
    if (parsed.categoryFound) { chooseCategory(parsed.category); return; }
    if (/\b(other|something else|skip|kuch aur|koi aur|anya|dusri|dusra)\b|अन्य|कुछ और|दूसरी|दूसरा/iu.test(text)
      || (window.SadakSpoken && SadakSpoken.intent(text) === 'skip')) { chooseCategory('Other'); return; }
    categoryRetries += 1;
    if (categoryRetries >= 2) { chooseCategory('Other'); return; }
    setNotice($('category-message'), t('ask.didntCatch'), 'warn');
    SadakVoice.speak(t('ask.didntCatch'));
  }

  function markCategory(category) {
    stopListening();
    draft.category = category;
    draft.categoryFound = true;
    $('category-tiles').querySelectorAll('[data-category]').forEach((tile) => tile.setAttribute('aria-pressed', String(tile.dataset.category === category)));
    $('category-next').disabled = false;
    $('category-next').querySelector('span').textContent = t(draft.landmark || loc.state === 'ok' ? 'ask.review' : 'ask.next');
  }

  function chooseCategory(category) {
    stopListening();
    draft.category = category;
    draft.categoryFound = true;
    nextStep();
  }

  // "Recent places": the last landmarks this phone reported from. There is no live nearby-places data behind this.
  const PLACES_KEY = 'sadak.places';
  const places = () => { try { return JSON.parse(localStorage.getItem(PLACES_KEY) || '[]').filter((p) => typeof p === 'string'); } catch (error) { return []; } };
  function rememberPlace(value) {
    const place = String(value || '').trim();
    if (!place) return;
    try { localStorage.setItem(PLACES_KEY, JSON.stringify([place, ...places().filter((p) => p !== place)].slice(0, 4))); } catch (error) { /* storage full */ }
  }
  function renderPlaces() {
    const list = places();
    $('landmark-recent').replaceChildren(...list.map((place) => {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'spot-row';
      row.setAttribute('aria-pressed', String(place === $('landmark-ask-input').value.trim()));
      const left = document.createElement('div');
      left.className = 'flex items-center gap-gutter-md min-w-0';
      const ring = document.createElement('span');
      ring.className = 'tile-ic';
      const icon = document.createElement('span');
      icon.className = 'material-symbols-outlined text-title-lg';
      icon.setAttribute('aria-hidden', 'true');
      icon.textContent = 'location_on';
      ring.append(icon);
      const label = document.createElement('span');
      label.className = 'font-title text-title-md tx-on min-w-0 break-words';
      label.textContent = place;
      left.append(ring, label);
      row.append(left);
      row.addEventListener('click', () => {
        $('landmark-ask-input').value = place;
        $('landmark-recent').querySelectorAll('.spot-row').forEach((other) => other.setAttribute('aria-pressed', String(other === row)));
      });
      return row;
    }));
    $('landmark-gpsline').textContent = loc.state === 'ok' ? t('gps.found', { m: loc.accuracy }) : t('gps.retry');
  }

  // The target repair time for the chosen severity comes from the public stats, so the number is the city's own.
  let slaDays = null;
  function showTarget() {
    const node = $('c-target');
    const days = slaDays && slaDays[draft.severity];
    node.textContent = days ? t('confirm.targetDays', { n: days }) : '-';
    if (!slaDays) {
      slaDays = {};
      fetch('/api/stats/public').then((response) => response.json()).then((stats) => { slaDays = stats.slaDays || {}; if (draft) showTarget(); }).catch(() => { slaDays = null; });
    }
  }

  function askLandmark() {
    renderPlaces();
    SadakTrack.event('followup');
    setMicCaption('idle');
    $('landmark-ask-input').value = '';
    setNotice($('landmark-message'), t('ask.landmarkSpoken'));
    show('landmark');
    askThenListen(t('ask.landmarkSpoken'), 'landmark-mic', (text) => {
      const parsed = SadakParser.parseComplaint(text);
      saveLandmark(parsed.landmark || text.replace(/\s+/g, ' ').trim().slice(0, 120));
    });
  }

  function saveLandmark(value) {
    const landmark = String(value || '').trim();
    if (!landmark && loc.state !== 'ok') {
      setNotice($('landmark-message'), t('ask.needPlace'), 'warn');
      SadakVoice.speak(t('ask.needPlace'));
      return;
    }
    stopListening();
    draft.landmark = landmark;
    rememberPlace(landmark);
    goConfirm();
  }

  // ---- confirm ------------------------------------------------------------------------

  function buildSeverityButtons() {
    const group = $('c-severity');
    group.replaceChildren(...SEVERITIES.map((severity) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.value = severity;
      button.setAttribute('aria-pressed', 'false');
      const label = document.createElement('span');
      label.textContent = t(`sev.${severity}`);
      const hint = document.createElement('small');
      hint.textContent = t(`sevHint.${severity}`);
      button.append(label, hint);
      button.addEventListener('click', () => { draft.severity = severity; renderConfirm(false); });
      return button;
    }));
  }

  function summaryText() {
    const category = t(`cat.${draft.category}`);
    const severity = t(`sevSpoken.${draft.severity}`);
    return draft.landmark
      ? t('confirm.summaryAt', { place: draft.landmark, category, severity })
      : t('confirm.summaryNoPlace', { category, severity });
  }

  const CATEGORY_ICONS = {
    Pothole: 'add_road', 'Road damage': 'construction', Streetlight: 'lightbulb', 'Water leakage': 'water_drop', Garbage: 'delete', 'Drain / manhole': 'format_list_bulleted',
    'Footpath / encroachment': 'directions_walk', 'Traffic signal / signage': 'traffic', 'Electrical hazard': 'electric_bolt', 'Water supply': 'plumbing', 'Public toilet': 'wc',
    'Stray animals': 'pets', 'Tree / park': 'park', 'Pollution / noise': 'noise_aware', Other: 'more_horiz',
  };

  function renderConfirm(resetInputs) {
    buildSeverityButtons();
    $('c-severity').querySelectorAll('button').forEach((button) => {
      button.setAttribute('aria-pressed', String(button.dataset.value === draft.severity));
    });
    $('c-category').value = draft.category;
    if (resetInputs) {
      $('c-transcript').textContent = draft.transcript;
      $('c-landmark').value = draft.landmark || '';
      $('c-description').value = draft.description;
    }
    $('c-summary').textContent = summaryText();
    $('c-cat-name').textContent = t(`cat.${draft.category}`);
    $('c-icon').textContent = CATEGORY_ICONS[draft.category] || 'report';
    $('c-place').textContent = draft.landmark || t('confirm.pinned');
    showTarget();
    renderLocation();
    renderPhoto();
  }

  function goConfirm() {
    stopListening();
    setMicCaption('idle');
    setNotice($('c-message'), '');
    renderConfirm(true);
    show('confirm');
    ensurePicker().then((p) => { if (p) { p.refresh(); syncMap(); } else $('c-map-hint').textContent = t('map.offline'); });
    SadakTrack.event('confirm_view');
    // Speak first, then listen for "yes, send" so the microphone never hears the app's own voice (no extra button on screen).
    SadakVoice.speak(`${summaryText()} ${t('confirm.askOk')}`).then((spokeAloud) => {
      if (spokeAloud && attemptVoice && SadakVoice.supported && !listening && currentView === 'confirm') sayYes();
    });
    checkDuplicates();
  }

  async function checkDuplicates() {
    nearby = [];
    $('dup-panel').hidden = true;
    if (loc.state !== 'ok' || !navigator.onLine) return;
    try {
      const query = new URLSearchParams({ category: draft.category, lat: String(loc.lat), lng: String(loc.lng) });
      const response = await fetch(`/api/complaints/duplicate-check?${query}`);
      if (!response.ok) return;
      const result = await response.json();
      if (!result.duplicate || currentView !== 'confirm') return;
      nearby = result.nearby;
      $('dup-body').textContent = t('dup.body', { n: nearby.length });
      $('dup-list').replaceChildren(...nearby.map((item) => {
        const li = document.createElement('li');
        li.textContent = t('dup.item', { id: item.id, status: t(`status.${item.status}`), supporters: item.supporters });
        return li;
      }));
      $('dup-panel').hidden = false;
      SadakVoice.speak(t('dup.body', { n: nearby.length }));
    } catch (error) {
      // Duplicate detection is a courtesy; never block filing on it.
    }
  }

  async function supportExisting() {
    const target = nearby[0];
    if (!target) return;
    $('dup-support').disabled = true;
    try {
      const response = await fetch(`/api/complaints/${encodeURIComponent(target.id)}/support`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ deviceId: SadakTrack.deviceId() }) });
      if (!response.ok) throw new Error();
      SadakMine.add({ id: target.id, token: '', category: draft.category, status: target.status, createdAt: target.createdAt, supported: true });
      $('dup-panel').hidden = true;
      $('dup-track').href = statusHref(target.id);
      $('dup-thanks-text').textContent = t('dup.thanks', { id: target.id });
      $('dup-thanks').hidden = false;
      SadakTrack.event('submit');
      SadakVoice.speak(t('dup.thanksSpoken'));
    } catch (error) {
      toast(t('err.network'));
    } finally {
      $('dup-support').disabled = false;
    }
  }

  // ---- photo --------------------------------------------------------------------------

  function renderPhoto() {
    const has = Boolean(photo);
    $('photo-preview').hidden = !has;
    if (has) $('photo-preview').src = photo;
    $('photo-actions').hidden = !has;
    $('photo-label').hidden = has;
  }

  async function onPhotoChosen() {
    const file = $('photo-input').files[0];
    if (!file) return;
    $('photo-message').textContent = t('photo.working');
    try {
      photo = await SadakPhoto.compressPhoto(file);
      $('photo-message').textContent = file.name || t('photo.ready');
    } catch (error) {
      photo = '';
      $('photo-message').textContent = error.message;
    }
    $('photo-input').value = '';
    renderPhoto();
  }

  // ---- submit -------------------------------------------------------------------------

  function buildPayload() {
    const payload = {
      category: draft.category,
      severity: draft.severity,
      landmark: $('c-landmark').value.trim(),
      description: $('c-description').value.trim() || draft.description,
      language: SadakVoice.getLanguage(),
      inputMode: draft.inputMode,
      provider: draft.provider,
    };
    if (loc.state === 'ok') {
      payload.lat = loc.lat;
      payload.lng = loc.lng;
      payload.accuracy = loc.accuracy;
      payload.pinSource = pinSource;
    }
    if (photo) payload.photo = photo;
    payload.deviceId = SadakTrack.deviceId();
    const name = $('c-name').value.trim();
    const phone = $('c-phone').value.trim();
    if (name) payload.contactName = name;
    if (phone) payload.contactPhone = phone;
    return payload;
  }

  function validate(payload) {
    if (!payload.description) return t('confirm.description');
    if (payload.lat === undefined && !payload.landmark) return t('ask.needPlace');
    return '';
  }

  async function submit() {
    if (submitting) return;
    stopListening();
    const payload = buildPayload();
    const problem = validate(payload);
    if (problem) { setNotice($('c-message'), problem, 'err'); SadakVoice.speak(problem); return; }
    setNotice($('c-message'), '');
    submitting = true;
    $('c-submit').disabled = true;
    $('c-submit').textContent = t('confirm.sending');

    try {
      if (!navigator.onLine) throw Object.assign(new Error('offline'), { offline: true });
      const result = await SadakOffline.sendComplaint(payload);
      SadakOffline.remember(result, payload);
      localStorage.setItem(CONTACT_KEY, JSON.stringify({ name: payload.contactName || '', phone: payload.contactPhone || '' }));
      SadakTrack.event('submit');
      if (activeReminder) { SadakAmbient.dismiss(activeReminder.id); activeReminder = null; }
      lastResult = result;
      showDone();
    } catch (error) {
      if (typeof error.status === 'number' && error.status < 500 && error.status !== 429) {
        setNotice($('c-message'), error.message, 'err');
        SadakVoice.speak(error.message);
      } else {
        const queued = SadakOffline.enqueueComplaint(payload);
        queuedLocalId = queued.localId;
        SadakTrack.event('queued');
        lastResult = null;
        showDone();
      }
    } finally {
      submitting = false;
      $('c-submit').disabled = false;
      $('c-submit').textContent = t('confirm.submit');
    }
  }

  // ---- done ---------------------------------------------------------------------------

  function showDone() {
    const queued = !lastResult;
    document.querySelector('#view-done .ticket').classList.toggle('queued', queued);
    $('done-numbered').hidden = queued;
    $('done-queued').hidden = !queued;
    $('done-title').textContent = queued ? t('done.queuedTitle') : t('done.title');
    if (!queued) {
      const { id, complaint, municipalConnected } = lastResult;
      $('done-number').textContent = id;
      $('d-issue').textContent = t(`cat.${complaint.category}`);
      $('d-place').textContent = complaint.landmark || (draft && draft.landmark) || '-';
      $('d-target').textContent = $('c-target').textContent;
      $('done-where').textContent = t('done.assigned', { dept: complaint.department });
      const url = `${SadakNative.publicOrigin()}/status?id=${encodeURIComponent(id)}`;
      $('done-share').href = `https://wa.me/?text=${encodeURIComponent(t('done.shareText', { id, url }))}`;
      $('done-track').href = statusHref(id);
      rememberPlace(complaint.landmark || (draft && draft.landmark));
      SadakVoice.speak(t('done.spoken', { digits: SadakI18n.spokenId(id) }));
    } else {
      SadakVoice.speak(t('done.queuedSpoken'));
    }
    show('done');
    // The receipt replaces the form: going "back" must not resubmit it.
    window.history.replaceState({ view: 'done' }, '');
  }

  function resetFlow() {
    stopListening();
    draft = null;
    photo = '';
    lastResult = null;
    queuedLocalId = '';
    nearby = [];
    attemptVoice = false;
    categoryRetries = 0;
    $('live-transcript').textContent = t('mic.ready');
    $('type-input').value = '';
    $('type-form').hidden = true;
    $('dup-thanks').hidden = true;
    $('photo-message').textContent = t('photo.hint');
    setNotice($('home-message'), '');
    setMicCaption('idle');
    show('home', false);
  }

  // ---- voice confirmation: "yes, send" ---------------------------------------------------

  function sayYes() {
    if (listening) { listening.stop(); return; }
    if (!SadakVoice.supported) { toast(t('say.unsupported')); return; }
    const button = $('c-say');
    button.classList.add('is-listening');
    button.setAttribute('aria-pressed', 'true');
    toast(t('confirm.listeningYes'));
    try {
      listening = SadakVoice.startRecognition({
        onStatus() {},
        onText() {},
        onEnd(text) {
          stopListening();
          const intent = SadakSpoken.intent(text);
          if (intent === 'yes') submit();
          else if (intent === 'no') { SadakVoice.speak(t('confirm.fixIt')); }
          else if (text) { SadakVoice.speak(t('confirm.askOk')); }
        },
        onError: (error) => { stopListening(); if (SadakVoice.errorKind(error) === 'denied') toast(t('say.denied')); },
      });
    } catch (error) {
      stopListening();
    }
  }


  // ---- listening mode: reminders -----------------------------------------------------------

  let reminderMovedNote = '';

  async function renderReminders() {
    const list = SadakAmbient.reminders();
    $('reminder-banner').hidden = list.length === 0;
    if (!list.length) return;
    const first = list[0];
    const place = first.landmark ? t('amb.near', { place: first.landmark }) : '';
    let text = t('amb.heard', { category: t(`cat.${first.category}`), place });
    $('reminder-text').textContent = text;
    $('reminder-more').textContent = list.length > 1 ? t('amb.more', { n: list.length - 1 }) : '';
    const moved = await SadakAmbient.movedMeters(first);
    if (moved !== null && moved > SadakAmbient.MOVED_METERS) {
      $('reminder-text').textContent = `${text} ${t('amb.moved', { m: moved })}`;
    }
  }

  async function reportReminder() {
    const reminder = SadakAmbient.reminders()[0];
    if (!reminder) return;
    activeReminder = reminder;
    const moved = await SadakAmbient.movedMeters(reminder);
    const time = new Date(reminder.heardAt).toLocaleTimeString(SadakVoice.getLanguage(), { hour: '2-digit', minute: '2-digit' });
    const description = t('amb.desc.text', { category: t(`cat.${reminder.category}`), time });
    SadakTrack.newSession();
    attemptVoice = false;
    draft = { category: reminder.category, categoryFound: true, severity: reminder.severity, landmark: reminder.landmark || '', description, transcript: description, inputMode: 'voice', provider: 'browser' };
    if (typeof reminder.lat === 'number') {
      loc = { state: 'ok', lat: reminder.lat, lng: reminder.lng, accuracy: reminder.accuracy || 0 };
      pinSource = 'reminder';
    } else {
      locate(true);
    }
    goConfirm();
    // The person may have walked on: the pin stays where it was heard and they are asked to check it.
    if (moved !== null && moved > SadakAmbient.MOVED_METERS) {
      reminderMovedNote = t('amb.moved', { m: moved });
      $('c-map-hint').textContent = reminderMovedNote;
      toast(reminderMovedNote);
    }
  }

  async function flagReminder() {
    const reminder = SadakAmbient.reminders()[0];
    if (!reminder) return;
    if (typeof reminder.lat !== 'number') { toast(t('amb.flagNeedLoc')); return; }
    try {
      const response = await fetch('/api/signals', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ category: reminder.category, lat: reminder.lat, lng: reminder.lng, deviceId: SadakTrack.deviceId() }) });
      if (!response.ok) throw new Error();
      SadakAmbient.dismiss(reminder.id);
      toast(t('amb.flagged'));
    } catch (error) {
      toast(t('err.network'));
    }
  }

  function renderAmbientStatus() {
    const on = SadakAmbient.isEnabled();
    $('ambient-toggle').checked = on;
    const node = $('ambient-status');
    node.hidden = !on;
    node.textContent = (document.hidden && !SadakAmbient.isNative()) ? t('amb.paused') : t(SadakAmbient.isNative() ? 'amb.onNative' : 'amb.on');
  }

  function wireAmbient() {
    if (!SadakAmbient.supported()) { $('ambient-card').hidden = true; return; }
    $('ambient-toggle').addEventListener('change', (event) => {
      if (event.target.checked) { $('ambient-dialog').showModal(); }
      else { SadakAmbient.disable(); renderAmbientStatus(); }
    });
    $('ambient-cancel').addEventListener('click', () => { $('ambient-dialog').close(); renderAmbientStatus(); });
    $('ambient-dialog').addEventListener('cancel', () => renderAmbientStatus());
    $('ambient-agree').addEventListener('click', async () => {
      $('ambient-dialog').close();
      locate(); // ask for the location permission now, so a later reminder can carry the spot
      await SadakAmbient.enable();
      renderAmbientStatus();
    });
    if (SadakAmbient.isNative()) {
      // On Android the service keeps listening in the background and the wording must say so.
      document.querySelector('[data-i18n="amb.consent1"]').dataset.i18n = 'amb.consent1native';
      document.querySelector('[data-i18n="amb.consent4"]').dataset.i18n = 'amb.consent4native';
      if (window.SadakI18n && SadakI18n.apply) SadakI18n.apply();
    }
    window.addEventListener('sadak:ambient-error', () => { toast(t('amb.denied')); renderAmbientStatus(); });
    window.addEventListener('sadak:heard', (event) => {
      renderReminders();
      SadakVoice.speak(t('amb.heardSpoken', { category: t(`cat.${event.detail.category}`) }));
    });
    window.addEventListener('sadak:reminders-changed', renderReminders);
    document.addEventListener('visibilitychange', () => { renderAmbientStatus(); if (!document.hidden) renderReminders(); });
    $('reminder-report').addEventListener('click', reportReminder);
    $('reminder-flag').addEventListener('click', flagReminder);
    $('reminder-later').addEventListener('click', () => { $('reminder-banner').hidden = true; });
    renderAmbientStatus();
    renderReminders();
    SadakAmbient.resumeIfEnabled();
  }

  // ---- wiring -------------------------------------------------------------------------

  function wire() {
    SadakVoice.initLanguageSelect($('language-select'));
    wireAmbient();
    $('mic').addEventListener('click', startVoice);
    $('stage-type').addEventListener('click', () => $('type-toggle').click());
    $('c-hear').addEventListener('click', () => { if (draft) SadakVoice.speak(summaryText()); });
    $('type-toggle').addEventListener('click', () => {
      $('type-form').hidden = !$('type-form').hidden;
      if (!$('type-form').hidden) $('type-input').focus();
    });
    $('type-form').addEventListener('submit', (event) => {
      event.preventDefault();
      processText($('type-input').value, 'text');
    });
    document.querySelectorAll('.example').forEach((button) => {
      button.addEventListener('click', () => {
        $('type-form').hidden = false;
        $('type-input').value = button.textContent;
        $('type-input').focus();
      });
    });

    // Tapping a tile only selects it (as in the design); "Next" moves on. Saying the problem still moves on by itself.
    $('category-tiles').addEventListener('click', (event) => {
      const tile = event.target.closest('[data-category]');
      if (tile) markCategory(tile.dataset.category);
    });
    $('category-next').addEventListener('click', () => { if (draft && draft.category && draft.categoryFound) { stopListening(); nextStep(); } });
    document.querySelectorAll('[data-edit]').forEach((button) => button.addEventListener('click', () => {
      stopListening();
      if (button.dataset.edit === 'category') { markCategory(draft.category); show('category'); }
      else { $('landmark-ask-input').value = draft.landmark || ''; renderPlaces(); show('landmark'); }
    }));
    $('done-close').addEventListener('click', () => $('done-another').click());
    $('category-mic').addEventListener('click', () => listenForAnswer({ micId: 'category-mic', onAnswer: answerCategory }));

    $('landmark-mic').addEventListener('click', () => listenForAnswer({
      micId: 'landmark-mic',
      onAnswer(text) {
        const parsed = SadakParser.parseComplaint(text);
        $('landmark-ask-input').value = parsed.landmark || text.slice(0, 120);
        saveLandmark($('landmark-ask-input').value);
      },
    }));
    $('landmark-save').addEventListener('click', () => saveLandmark($('landmark-ask-input').value));
    $('landmark-ask-input').addEventListener('keydown', (event) => { if (event.key === 'Enter') saveLandmark(event.target.value); });
    $('landmark-gps').addEventListener('click', () => { locate(true); });
    $('landmark-map').addEventListener('click', () => { stopListening(); draft.landmark = draft.landmark || ''; goConfirm(); $('c-map-hint').textContent = t('map.hint'); });

    $('c-category').addEventListener('change', (event) => {
      draft.category = event.target.value;
      draft.categoryFound = true;
      renderConfirm(false);
      checkDuplicates();
    });
    $('c-landmark').addEventListener('input', (event) => { draft.landmark = event.target.value.trim(); $('c-summary').textContent = summaryText(); });
    $('c-landmark-mic').addEventListener('click', () => listenForAnswer({
      micId: 'c-landmark-mic',
      onAnswer(text) {
        const parsed = SadakParser.parseComplaint(text);
        $('c-landmark').value = parsed.landmark || text.slice(0, 120);
        draft.landmark = $('c-landmark').value;
        setNotice($('c-summary'), summaryText());
      },
    }));
    $('c-gps-retry').addEventListener('click', () => { locate(true); });
    $('photo-input').addEventListener('change', onPhotoChosen);
    $('photo-remove').addEventListener('click', () => { photo = ''; $('photo-message').textContent = t('photo.hint'); renderPhoto(); });
    $('c-submit').addEventListener('click', submit);
    $('c-say').addEventListener('click', sayYes);
    $('c-restart').addEventListener('click', resetFlow);
    document.querySelectorAll('[data-back]').forEach((button) => button.addEventListener('click', goBack));
    $('dup-support').addEventListener('click', supportExisting);
    $('dup-new').addEventListener('click', () => { $('dup-panel').hidden = true; });
    $('dup-done').addEventListener('click', resetFlow);

    $('done-another').addEventListener('click', resetFlow);
    $('done-hear').addEventListener('click', () => lastResult && SadakVoice.speak(t('done.spoken', { digits: SadakI18n.spokenId(lastResult.id) })));
    $('done-copy').addEventListener('click', async () => {
      if (!lastResult) return;
      try { await navigator.clipboard.writeText(lastResult.id); toast(t('done.copied')); } catch (error) { toast(lastResult.id); }
    });

    // Mute toggle
    const muteButton = $('mute-button');
    function renderMute() {
      const muted = SadakVoice.isMuted();
      muteButton.setAttribute('aria-pressed', String(!muted));
      muteButton.setAttribute('aria-label', t(muted ? 'voice.off' : 'voice.on'));
      muteButton.querySelector('.material-symbols-outlined').textContent = muted ? 'volume_off' : 'volume_up';
    }
    muteButton.addEventListener('click', () => SadakVoice.setMuted(!SadakVoice.isMuted()));
    window.addEventListener('sadak:mute-change', renderMute);
    renderMute();

    // Voice engine choice appears only when Wispr Flow is configured on the server.
    window.addEventListener('sadak:provider-config', (event) => {
      $('engine-box').hidden = !event.detail.wisprFlowAvailable;
      $('engine').value = SadakVoice.getProvider();
      if (SadakVoice.supported && !draft && $('type-form').hidden === false && !$('type-input').value) $('type-form').hidden = true;
    });
    $('engine').addEventListener('change', (event) => SadakVoice.setProvider(event.target.value));

    // Offline queue banner
    function renderQueue() {
      const count = SadakOffline.getQueuedCount();
      $('queue-banner').hidden = count === 0;
      $('queue-text').textContent = t('home.queued', { n: count });
    }
    $('queue-send').addEventListener('click', () => SadakOffline.flushQueue());
    window.addEventListener('sadak:queue-changed', renderQueue);
    window.addEventListener('sadak:queue-sent', (event) => {
      renderQueue();
      toast(`${event.detail.id}`);
      if (currentView === 'done' && !lastResult) {
        const mine = SadakMine.get(event.detail.id);
        lastResult = { id: event.detail.id, token: mine && mine.token, complaint: { department: '' }, municipalConnected: SadakVoice.municipalConnected };
        fetch(`/api/complaints/${encodeURIComponent(event.detail.id)}`).then((r) => r.json()).then((complaint) => {
          lastResult.complaint = complaint;
          showDone();
        }).catch(() => showDone());
      }
    });
    window.addEventListener('online', renderQueue);
    renderQueue();

    // Install prompt
    window.addEventListener('beforeinstallprompt', (event) => {
      event.preventDefault();
      installPrompt = event;
      $('install-button').hidden = false;
    });
    $('install-button').addEventListener('click', async () => {
      if (!installPrompt) return;
      installPrompt.prompt();
      await installPrompt.userChoice.catch(() => {});
      installPrompt = null;
      $('install-button').hidden = true;
    });

    window.addEventListener('sadak:language-change', () => {
      setMicCaption(($('mic-caption').dataset.state) || 'idle');
      if (currentView === 'confirm' && draft) renderConfirm(false);
      renderQueue();
    });

    // Pre-filled contact for repeat reporters (stored only on this phone).
    try {
      const saved = JSON.parse(localStorage.getItem(CONTACT_KEY) || 'null');
      if (saved) { $('c-name').value = saved.name || ''; $('c-phone').value = saved.phone || ''; }
    } catch (error) { /* ignore */ }

    // Warm GPS silently when permission was already granted on an earlier visit.
    if (navigator.permissions && navigator.permissions.query) {
      navigator.permissions.query({ name: 'geolocation' }).then((status) => { if (status.state === 'granted') locate(); }).catch(() => {});
    }
    setMicCaption('idle');
    if (!SadakVoice.supported && !('webkitSpeechRecognition' in window) && !('SpeechRecognition' in window)) {
      // Wispr Flow availability is only known after the config request; wait before deciding.
      window.setTimeout(() => {
        if (!SadakVoice.supported && !draft) openTypeForm(t('say.unsupported'));
      }, 1500);
    }
    window.history.replaceState({ view: 'home' }, '');
  }

  document.addEventListener('DOMContentLoaded', wire);
    renderLast();
})();
