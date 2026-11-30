(function () {
  'use strict';

  const DRAFT_KEY = 'sadakSaathi:draft';
  const micButton = document.getElementById('mic-button');
  const fallbackForm = document.getElementById('fallback-form');
  const transcriptInput = document.getElementById('transcript-input');
  const liveTranscript = document.getElementById('live-transcript');
  const message = document.getElementById('home-message');
  const example = document.getElementById('too-short-example');
  const hearPrompt = document.getElementById('hear-prompt');
  const languageSelect = document.getElementById('language-select');
  const providerSelect = document.getElementById('voice-provider');
  let listening = null;
  let handlingText = false;

  SadakVoice.initLanguageSelect(languageSelect);
  SadakVoice.initProviderSelect(providerSelect);

  function homePrompt() {
    return SadakVoice.getLanguage() === 'hi-IN'
      ? 'माइक दबाएँ और बताएँ कि गड्ढा कहाँ है। हिंदी या अंग्रेज़ी, दोनों चलेंगी।'
      : 'Tap and speak. Hindi ya English dono chalega.';
  }

  function updatePrompt() {
    document.getElementById('home-prompt').textContent = homePrompt();
  }

  function announce(text, shouldSpeak = true) {
    message.textContent = text;
    if (shouldSpeak) SadakVoice.speak(text);
  }

  function showFallback(reason) {
    fallbackForm.hidden = false;
    micButton.hidden = true;
    if (reason) announce(reason);
    transcriptInput.focus();
  }

  async function processTranscript(rawText) {
    if (handlingText) return;
    handlingText = true;
    const text = String(rawText || '').trim();
    if (!text) {
      announce('No speech was detected. Please try again or type your complaint.');
      handlingText = false;
      return;
    }

    message.textContent = 'Understanding your complaint…';
    try {
      const response = await fetch('/api/parse', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
      });
      if (!response.ok) throw new Error('Could not understand the complaint.');
      const parsed = await response.json();
      const wordCount = text.split(/\s+/u).length;

      if (wordCount < 5 && parsed.category === 'Other') {
        example.hidden = false;
        showFallback(
          'Please describe it again with a little more detail. Example: Main Sector 12 ke paas gaddha hai.',
        );
        transcriptInput.value = text;
        handlingText = false;
        return;
      }

      const draft = {
        transcript: text,
        ...parsed,
        language: SadakVoice.getLanguage(),
        landmarkAsked: false,
      };
      sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
      window.location.assign('/confirm.html');
    } catch (error) {
      showFallback('The server could not be reached. Type your complaint and try again.');
      transcriptInput.value = text;
    } finally {
      handlingText = false;
    }
  }

  function startListening() {
    if (!SadakVoice.supported) {
      showFallback('Speech recognition is not supported here. Please type your complaint below.');
      return;
    }

    example.hidden = true;
    liveTranscript.textContent = '';
    micButton.classList.add('is-listening');
    micButton.setAttribute('aria-pressed', 'true');
    announce('Allow microphone access, then speak your complaint.', false);

    try {
      listening = SadakVoice.startRecognition({
        onStatus(text) {
          message.textContent = text;
          liveTranscript.hidden = false;
          liveTranscript.textContent = text;
        },
        onText(text) {
          liveTranscript.hidden = false;
          liveTranscript.textContent = text;
          transcriptInput.value = text;
        },
        onEnd(text) {
          micButton.classList.remove('is-listening');
          micButton.setAttribute('aria-pressed', 'false');
          listening = null;
          if (text) processTranscript(text);
          else announce('No speech was detected. Please try again or type your complaint.');
        },
        onError(error) {
          micButton.classList.remove('is-listening');
          micButton.setAttribute('aria-pressed', 'false');
          listening = null;
          liveTranscript.textContent = '';
          const code = typeof error === 'string' ? error : error.name;
          const detail = typeof error === 'string' ? '' : error.message;
          if (code === 'not-allowed' || code === 'service-not-allowed' || code === 'NotAllowedError') {
            showFallback('Microphone permission was denied. You can still type your complaint.');
          } else if (code !== 'aborted') {
            announce(detail || 'Speech input did not work. Please try again or type your complaint.');
          }
        },
      });
    } catch (error) {
      micButton.classList.remove('is-listening');
      showFallback(error.message);
    }
  }

  micButton.addEventListener('click', () => {
    if (listening) listening.stop();
    else startListening();
  });

  if (hearPrompt) hearPrompt.addEventListener('click', () => SadakVoice.speak(homePrompt()));
  window.addEventListener('sadak:language-change', updatePrompt);
  window.addEventListener('sadak:provider-change', (event) => {
    message.textContent = event.detail.provider === 'wispr'
      ? 'Wispr Flow selected. Your audio is transcribed through the secure server.'
      : 'Browser speech selected.';
  });
  window.addEventListener('sadak:provider-config', () => {
    if (SadakVoice.supported && fallbackForm.hidden === false && !correcting) {
      fallbackForm.hidden = true;
      micButton.hidden = false;
    }
  });

  fallbackForm.addEventListener('submit', (event) => {
    event.preventDefault();
    processTranscript(transcriptInput.value);
  });

  updatePrompt();
  // Browsers may block autoplay; spoken instructions are attempted after the tap gesture.
  SadakVoice.speak(homePrompt());

  const correcting = new URLSearchParams(window.location.search).get('correct') === '1';
  const savedDraft = sessionStorage.getItem(DRAFT_KEY);
  if (correcting && savedDraft) {
    try {
      const draft = JSON.parse(savedDraft);
      transcriptInput.value = draft.transcript || '';
      showFallback('Correct your description, then continue.');
    } catch (error) {
      sessionStorage.removeItem(DRAFT_KEY);
    }
  } else if (!SadakVoice.supported) {
    showFallback('Speech recognition is not supported here. Please type your complaint below.');
  }
})();
