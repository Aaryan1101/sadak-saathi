(function () {
  'use strict';

  const LANGUAGE_KEY = 'sadakSaathi:language';
  const PROVIDER_KEY = 'sadakSaathi:voiceProvider';
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  let activeRecognition = null;
  let wisprFlowAvailable = false;

  function getLanguage() {
    const saved = localStorage.getItem(LANGUAGE_KEY);
    return saved === 'hi-IN' ? 'hi-IN' : 'en-IN';
  }

  function setLanguage(language) {
    const next = language === 'hi-IN' ? 'hi-IN' : 'en-IN';
    localStorage.setItem(LANGUAGE_KEY, next);
    if (activeRecognition) activeRecognition.stop();
    window.dispatchEvent(new CustomEvent('sadak:language-change', { detail: { language: next } }));
  }

  function initLanguageSelect(select) {
    if (!select) return;
    select.value = getLanguage();
    const toggle = select.closest('.language-toggle');
    const buttons = toggle ? Array.from(toggle.querySelectorAll('[data-language]')) : [];

    function syncButtons() {
      buttons.forEach((button) => {
        const active = button.dataset.language === select.value;
        button.classList.toggle('is-active', active);
        button.setAttribute('aria-pressed', String(active));
      });
    }

    buttons.forEach((button) => {
      button.addEventListener('click', () => {
        if (select.value === button.dataset.language) return;
        select.value = button.dataset.language;
        select.dispatchEvent(new Event('change', { bubbles: true }));
      });
    });
    select.addEventListener('change', () => {
      setLanguage(select.value);
      syncButtons();
    });
    syncButtons();
  }

  function getProvider() {
    return localStorage.getItem(PROVIDER_KEY) === 'wispr' ? 'wispr' : 'browser';
  }

  function setProvider(provider) {
    const next = provider === 'wispr' && wisprFlowAvailable ? 'wispr' : 'browser';
    localStorage.setItem(PROVIDER_KEY, next);
    if (activeRecognition) activeRecognition.stop();
    window.dispatchEvent(new CustomEvent('sadak:provider-change', {
      detail: { provider: next, wisprFlowAvailable },
    }));
  }

  function initProviderSelect(select) {
    if (!select) return;
    select.value = getProvider();
    select.addEventListener('change', () => setProvider(select.value));
  }

  async function refreshProviders() {
    try {
      const response = await fetch('/api/voice-config');
      const config = await response.json();
      wisprFlowAvailable = Boolean(config.wisprFlow);
    } catch (error) {
      wisprFlowAvailable = false;
    }

    const select = document.getElementById('voice-provider');
    if (select) {
      select.querySelector('[value="wispr"]').disabled = !wisprFlowAvailable;
      select.value = getProvider();
    }
    if (getProvider() === 'wispr' && !wisprFlowAvailable) setProvider('browser');
    window.dispatchEvent(new CustomEvent('sadak:provider-config', {
      detail: { wisprFlowAvailable },
    }));
    return wisprFlowAvailable;
  }

  // Speech output always mirrors text already visible in the interface.
  function speak(text, language = getLanguage()) {
    if (!('speechSynthesis' in window) || !String(text || '').trim()) return null;
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = language;
    utterance.rate = 0.96;
    utterance.pitch = 1;
    const voices = window.speechSynthesis.getVoices();
    const matchingVoice = voices.find((voice) => voice.lang === language)
      || voices.find((voice) => voice.lang.startsWith(language.slice(0, 2)));
    if (matchingVoice) utterance.voice = matchingVoice;
    window.speechSynthesis.speak(utterance);
    return utterance;
  }

  /**
   * Start one-shot recognition with interim results and an eight-second silence timer.
   * The caller displays every transcript through onText.
   */
  function startRecognition({ onText, onEnd, onError, onStatus }) {
    if (getProvider() === 'wispr') {
      if (!window.SadakWispr) throw new Error('Wispr Flow support is not loaded.');
      const handle = window.SadakWispr.start({
        language: getLanguage(),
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

    if (!SpeechRecognition) throw new Error('Speech recognition is not supported in this browser.');

    if (activeRecognition) activeRecognition.stop();
    const recognition = new SpeechRecognition();
    activeRecognition = recognition;
    recognition.lang = getLanguage();
    recognition.continuous = false;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;

    let finalText = '';
    let interimText = '';
    let silenceTimer = null;

    function armSilenceTimer() {
      window.clearTimeout(silenceTimer);
      silenceTimer = window.setTimeout(() => {
        if (recognition) recognition.stop();
      }, 8000);
    }

    recognition.onstart = () => armSilenceTimer();

    recognition.onresult = (event) => {
      // SpeechRecognition may revise an interim result as it hears more audio.
      // Rebuild from the current result list so revisions replace old text.
      finalText = '';
      interimText = '';
      for (let index = 0; index < event.results.length; index += 1) {
        const result = event.results[index];
        if (result.isFinal) finalText += result[0].transcript;
        else interimText += result[0].transcript;
      }

      const combined = `${finalText}${interimText}`.trim();
      if (combined && onText) onText(combined, Boolean(interimText));
      if (finalText.trim()) recognition.stop();
      else armSilenceTimer();
    };

    recognition.onerror = (event) => {
      window.clearTimeout(silenceTimer);
      if (onError) onError(event.error || 'speech-error');
    };

    recognition.onend = () => {
      window.clearTimeout(silenceTimer);
      if (activeRecognition === recognition) activeRecognition = null;
      const transcript = `${finalText}${interimText}`.trim();
      if (onEnd) onEnd(transcript);
    };

    recognition.start();
    return {
      stop() {
        window.clearTimeout(silenceTimer);
        recognition.stop();
      },
    };
  }

  window.SadakVoice = {
    get supported() {
      return Boolean(SpeechRecognition) || wisprFlowAvailable;
    },
    getLanguage,
    setLanguage,
    initLanguageSelect,
    getProvider,
    setProvider,
    initProviderSelect,
    refreshProviders,
    speak,
    startRecognition,
  };

  document.addEventListener('DOMContentLoaded', refreshProviders);
})();
