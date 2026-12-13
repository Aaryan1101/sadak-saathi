/* Voice layer: language choice, speech recognition (browser engine or Wispr Flow),
 * and spoken guidance. Everything the app says aloud is also shown on screen. */
(function () {
  'use strict';

  const LANGUAGE_KEY = 'sadakSaathi:language';
  const PROVIDER_KEY = 'sadakSaathi:voiceProvider';
  const MUTE_KEY = 'sadakSaathi:muted';
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;

  // Speech-to-text locales Chrome and Wispr Flow support. Category/severity keyword
  // coverage is strongest for Hindi/Hinglish/English; for the rest the app falls back
  // to one tap on a category picture, so nobody is blocked.
  const LANGUAGES = [
    { code: 'hi-IN', label: 'हिन्दी' },
    { code: 'en-IN', label: 'English' },
    { code: 'mr-IN', label: 'मराठी (beta)' },
    { code: 'gu-IN', label: 'ગુજરાતી (beta)' },
    { code: 'pa-IN', label: 'ਪੰਜਾਬੀ (beta)' },
    { code: 'bn-IN', label: 'বাংলা (beta)' },
    { code: 'ta-IN', label: 'தமிழ் (beta)' },
    { code: 'te-IN', label: 'తెలుగు (beta)' },
    { code: 'kn-IN', label: 'ಕನ್ನಡ (beta)' },
    { code: 'ml-IN', label: 'മലയാളം (beta)' },
  ];
  const CODES = LANGUAGES.map((language) => language.code);

  let activeRecognition = null;
  let wisprFlowAvailable = false;
  let municipalConnected = false;
  let voicesReady = false;

  function getLanguage() {
    const saved = localStorage.getItem(LANGUAGE_KEY);
    if (CODES.includes(saved)) return saved;
    // First visit: follow the phone. English stays English (Hinglish is understood in every language);
    // only a phone set to Hindi or another listed language starts in that language.
    const wanted = (navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language || '']).map((l) => String(l).toLowerCase());
    for (const tag of wanted) {
      const match = CODES.find((code) => code.toLowerCase() === tag) || CODES.find((code) => code.slice(0, 2).toLowerCase() === tag.slice(0, 2) && tag.slice(0, 2) !== 'en');
      if (match) return match;
      if (tag.startsWith('en')) return 'en-IN';
    }
    return 'en-IN';
  }

  function setLanguage(language) {
    const next = CODES.includes(language) ? language : 'en-IN';
    localStorage.setItem(LANGUAGE_KEY, next);
    if (activeRecognition) activeRecognition.stop();
    if (window.speechSynthesis) window.speechSynthesis.cancel();
    window.dispatchEvent(new CustomEvent('sadak:language-change', { detail: { language: next } }));
  }

  function initLanguageSelect(select) {
    if (!select) return;
    select.replaceChildren(
      ...LANGUAGES.map((language) => {
        const option = document.createElement('option');
        option.value = language.code;
        option.textContent = language.label;
        return option;
      }),
    );
    select.value = getLanguage();
    select.addEventListener('change', () => setLanguage(select.value));
    // Changed from elsewhere (an account's preferred language): keep the picker honest.
    window.addEventListener('sadak:language-change', () => { select.value = getLanguage(); });
  }

  function getProvider() {
    // Wispr Flow is the default engine whenever the server has a key, unless the person chose the browser one.
    const saved = localStorage.getItem(PROVIDER_KEY);
    const onAndroid = Boolean(window.SadakNative && window.SadakNative.available());
    if (!wisprFlowAvailable) return onAndroid ? 'android' : 'browser';
    if (saved === 'browser') return onAndroid ? 'android' : 'browser';
    return 'wispr';
  }

  function setProvider(provider) {
    const next = provider === 'wispr' && wisprFlowAvailable ? 'wispr' : 'browser';
    localStorage.setItem(PROVIDER_KEY, next);
    if (activeRecognition) activeRecognition.stop();
    window.dispatchEvent(new CustomEvent('sadak:provider-change', { detail: { provider: next, wisprFlowAvailable } }));
  }

  async function refreshProviders() {
    try {
      const response = await fetch('/api/voice-config');
      const config = await response.json();
      wisprFlowAvailable = Boolean(config.wisprFlow);
      municipalConnected = Boolean(config.municipalConnected);
    } catch (error) {
      // Offline: keep the last known engine choice and fall back to the browser engine.
      wisprFlowAvailable = false;
    }
    if (localStorage.getItem(PROVIDER_KEY) === 'wispr' && !wisprFlowAvailable) localStorage.setItem(PROVIDER_KEY, 'browser');
    window.dispatchEvent(new CustomEvent('sadak:provider-config', { detail: { wisprFlowAvailable, municipalConnected } }));
    return wisprFlowAvailable;
  }

  // ---- Spoken guidance ------------------------------------------------------------

  function isMuted() {
    return localStorage.getItem(MUTE_KEY) === '1';
  }

  function setMuted(muted) {
    localStorage.setItem(MUTE_KEY, muted ? '1' : '0');
    if (muted && window.speechSynthesis) window.speechSynthesis.cancel();
    window.dispatchEvent(new CustomEvent('sadak:mute-change', { detail: { muted } }));
  }

  function pickVoice(lang) {
    const voices = window.speechSynthesis.getVoices();
    voicesReady = voices.length > 0;
    return voices.find((voice) => voice.lang === lang)
      || voices.find((voice) => voice.lang.replace('_', '-') === lang)
      || voices.find((voice) => voice.lang.startsWith(lang.slice(0, 2)));
  }

  /**
   * Speak `text` in the interface language (Hindi voice for Hindi UI, Indian English otherwise).
   * Resolves when speech ends, so a prompt can be followed by listening without the
   * microphone hearing the app's own voice.
   */
  function speak(text) {
    return new Promise((resolve) => {
      const content = String(text || '').trim();
      if (!content || isMuted() || !('speechSynthesis' in window)) return resolve(false);
      const lang = window.SadakI18n && window.SadakI18n.uiFor(getLanguage()) === 'hi' ? 'hi-IN' : 'en-IN';
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(content);
      utterance.lang = lang;
      utterance.rate = 0.95;
      const voice = pickVoice(lang);
      if (voice) utterance.voice = voice;
      let settled = false;
      const done = (value) => {
        if (settled) return;
        settled = true;
        window.dispatchEvent(new Event('sadak:mic-end'));
        resolve(value);
      };
      window.dispatchEvent(new Event('sadak:mic-start')); // do not "hear" our own voice
      utterance.onend = () => done(true);
      utterance.onerror = () => done(false);
      // Some engines never fire onend; never block the flow on speech.
      window.setTimeout(() => done(false), Math.min(30000, 2500 + content.length * 90));
      window.speechSynthesis.speak(utterance);
    });
  }

  function stopSpeaking() {
    if (window.speechSynthesis) window.speechSynthesis.cancel();
  }

  // ---- Microphone level ---------------------------------------------------------------
  // Whatever is listening (the system recogniser in the app, the browser's own, Wispr Flow) reports how
  // loud the voice is. It is smoothed here and written to --level (0 to 1) on <html>, so the rings and
  // the mic on screen move with the voice. If no level ever arrives, the stage falls back to a slow breath.
  const meter = { level: 0, target: 0, frame: 0, stream: null, context: null, input: null };

  function paintLevel() {
    meter.target *= 0.9; // silence between reports relaxes the rings
    meter.level += (meter.target - meter.level) * (meter.target > meter.level ? 0.55 : 0.14);
    document.documentElement.style.setProperty('--level', meter.level.toFixed(3));
    if (meter.level > 0.004 || meter.target > 0.004) meter.frame = window.requestAnimationFrame(paintLevel);
    else { meter.frame = 0; meter.level = 0; document.documentElement.style.setProperty('--level', '0'); }
  }

  function setLevel(value) {
    meter.target = Math.max(0, Math.min(1, value));
    document.documentElement.dataset.level = 'on';
    if (!meter.frame) meter.frame = window.requestAnimationFrame(paintLevel);
  }

  function meterAttach(stream, ownsStream) {
    meterStop();
    try {
      const Context = window.AudioContext || window.webkitAudioContext;
      if (!Context) return;
      meter.context = new Context();
      meter.input = meter.context.createMediaStreamSource(stream);
      const analyser = meter.context.createAnalyser();
      analyser.fftSize = 512;
      meter.input.connect(analyser);
      meter.stream = ownsStream ? stream : null;
      const samples = new Uint8Array(analyser.fftSize);
      const read = () => {
        if (!meter.context) return;
        analyser.getByteTimeDomainData(samples);
        let energy = 0;
        for (let index = 0; index < samples.length; index += 1) { const centred = (samples[index] - 128) / 128; energy += centred * centred; }
        setLevel(Math.sqrt(energy / samples.length) * 5);
        meter.reader = window.requestAnimationFrame(read);
      };
      read();
    } catch (error) { meterStop(); }
  }

  function meterStop() {
    if (meter.reader) window.cancelAnimationFrame(meter.reader);
    meter.reader = 0;
    if (meter.stream) meter.stream.getTracks().forEach((track) => track.stop());
    if (meter.context) meter.context.close().catch(() => {});
    meter.stream = null; meter.context = null; meter.input = null;
  }

  // The browser's recogniser reports no loudness, so the page listens alongside it. If the phone will not
  // share the microphone, nothing is lost: the stage keeps its slow breath.
  function meterOwn() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return;
    navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
      .then((stream) => { if (activeRecognition) meterAttach(stream, true); else stream.getTracks().forEach((track) => track.stop()); })
      .catch(() => {});
  }

  window.addEventListener('sadak:mic-end', () => { meterStop(); meter.target = 0; delete document.documentElement.dataset.level; });

  // ---- Recognition ------------------------------------------------------------------

  /**
   * One-shot recognition with interim results. It ends on the final result, or after
   * eight seconds without speech. Callers show every transcript through onText.
   */
  function startRecognition({ onText, onEnd, onError, onStatus, noDialog }) {
    stopSpeaking();
    const language = getLanguage();
    // Listening mode must never run a second recognizer alongside this one.
    window.dispatchEvent(new Event('sadak:mic-start'));
    const finish = (fn) => (...args) => {
      window.dispatchEvent(new Event('sadak:mic-end'));
      if (fn) fn(...args);
    };
    onEnd = finish(onEnd);
    onError = finish(onError);

    if (getProvider() === 'wispr') {
      if (!window.SadakWispr) throw new Error('Wispr Flow support is not loaded.');
      const handle = window.SadakWispr.start({
        language,
        onStatus,
        onText,
        onEnd(text) {
          if (activeRecognition === handle) activeRecognition = null;
          if (onEnd) onEnd(text);
        },
        onError(error) {
          if (activeRecognition === handle) activeRecognition = null;
          if (onError) onError(error);
        },
      });
      activeRecognition = handle;
      return handle;
    }

    if (getProvider() === 'android') {
      // The Android app's WebView has no Web Speech API: use the system recogniser via the plugin.
      const native = window.SadakNative.plugin();
      let partialHandle = null;
      let ended = false;
      const handle = { stop() { native.cancelListen().catch(() => {}); } };
      if (activeRecognition) activeRecognition.stop();
      activeRecognition = handle;
      // The native bridge hands back either a promise or a bare handle depending on the platform: accept both.
      const release = (listener) => { try { Promise.resolve(listener && listener.remove && listener.remove()).catch(() => {}); } catch (error) { /* already removed */ } };
      const cleanup = () => {
        ended = true;
        release(partialHandle);
        release(levelHandle);
        if (activeRecognition === handle) activeRecognition = null;
      };
      let levelHandle = null;
      const listen = (name, callback, assign) => {
        try {
          Promise.resolve(native.addListener(name, callback))
            .then((listener) => { if (ended) release(listener); else assign(listener); })
            .catch(() => {});
        } catch (error) { /* a missing level or partial feed only loses the live animation */ }
      };
      listen('level', (event) => { if (!ended) setLevel((Number(event.rms) + 2) / 12); }, (listener) => { levelHandle = listener; });
      listen('partial', (event) => { if (!ended && onText && event.text) onText(event.text, true); }, (listener) => { partialHandle = listener; });
      native.listenOnce({ language, noDialog: Boolean(noDialog) }).then((result) => {
        cleanup();
        const text = String((result && result.text) || '').trim();
        if (text && onText) onText(text, false);
        if (onEnd) onEnd(text);
      }).catch((error) => {
        cleanup();
        if (onError) onError((error && (error.code || error.message)) || 'error');
      });
      return handle;
    }

    if (!SpeechRecognition) throw new Error('unsupported');
    if (activeRecognition) activeRecognition.stop();
    const recognition = new SpeechRecognition();
    recognition.lang = language;
    recognition.continuous = false;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;

    let finalText = '';
    let interimText = '';
    let silenceTimer = null;
    let failed = false;

    const handle = {
      stop() {
        window.clearTimeout(silenceTimer);
        try { recognition.stop(); } catch (error) { /* already stopped */ }
      },
    };
    activeRecognition = handle;

    function armSilenceTimer() {
      window.clearTimeout(silenceTimer);
      silenceTimer = window.setTimeout(() => handle.stop(), 8000);
    }

    recognition.onstart = armSilenceTimer;

    recognition.onresult = (event) => {
      // The engine revises interim results; rebuild from the full list each time.
      finalText = '';
      interimText = '';
      for (let index = 0; index < event.results.length; index += 1) {
        const result = event.results[index];
        if (result.isFinal) finalText += result[0].transcript;
        else interimText += result[0].transcript;
      }
      const combined = `${finalText} ${interimText}`.trim();
      if (combined && onText) onText(combined, Boolean(interimText));
      if (finalText.trim()) handle.stop();
      else armSilenceTimer();
    };

    recognition.onerror = (event) => {
      window.clearTimeout(silenceTimer);
      // "no-speech" and "aborted" are normal endings handled by onend with empty text.
      if (event.error === 'no-speech' || event.error === 'aborted') return;
      failed = true;
      if (onError) onError(event.error || 'speech-error');
    };

    recognition.onend = () => {
      window.clearTimeout(silenceTimer);
      if (activeRecognition === handle) activeRecognition = null;
      if (failed) return;
      if (onEnd) onEnd(`${finalText} ${interimText}`.trim());
    };

    try {
      recognition.start();
      meterOwn();
    } catch (error) {
      activeRecognition = null;
      throw error;
    }
    return handle;
  }

  /** Normalizes the many shapes of recognition errors into one small vocabulary. */
  function errorKind(error) {
    const code = typeof error === 'string' ? error : (error && (error.name || error.message)) || '';
    if (/not-allowed|service-not-allowed|NotAllowed|Permission/i.test(code)) return 'denied';
    if (/network/i.test(code) || (!navigator.onLine && code)) return 'network';
    if (/unsupported|not-supported|language-not-supported/i.test(code)) return 'unsupported';
    return 'error';
  }

  window.SadakVoice = {
    setLevel,
    get level() { return meter.level; },
    get supported() {
      return Boolean(SpeechRecognition) || Boolean(window.SadakNative && window.SadakNative.available()) || (wisprFlowAvailable && window.SadakWispr && window.SadakWispr.supported());
    },
    get wisprFlowAvailable() { return wisprFlowAvailable; },
    get municipalConnected() { return municipalConnected; },
    LANGUAGES,
    getLanguage,
    setLanguage,
    initLanguageSelect,
    getProvider,
    setProvider,
    refreshProviders,
    isMuted,
    setMuted,
    speak,
    stopSpeaking,
    startRecognition,
    errorKind,
  };

  if ('speechSynthesis' in window) {
    // Voices load asynchronously in Chrome.
    window.speechSynthesis.addEventListener?.('voiceschanged', () => { voicesReady = true; });
  }
  document.addEventListener('DOMContentLoaded', refreshProviders);
})();
