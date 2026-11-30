(function () {
  'use strict';

  const DRAFT_KEY = 'sadakSaathi:draft';
  const LAST_COMPLAINT_KEY = 'sadakSaathi:lastComplaint';
  const transcript = document.getElementById('transcript');
  const categoryChip = document.getElementById('category-chip');
  const severityChip = document.getElementById('severity-chip');
  const landmarkInput = document.getElementById('landmark-input');
  const locationStatus = document.getElementById('location-status');
  const followUp = document.getElementById('follow-up');
  const summary = document.getElementById('summary');
  const submitButton = document.getElementById('submit-button');
  const confirmMessage = document.getElementById('confirm-message');
  const duplicateDialog = document.getElementById('duplicate-dialog');
  const offlinePanel = document.getElementById('offline-panel');
  const offlineMessage = document.getElementById('offline-message');
  const photoInput = document.getElementById('photo-input');
  const photoPreview = document.getElementById('photo-preview');
  const removePhoto = document.getElementById('remove-photo');
  const photoMessage = document.getElementById('photo-message');
  const hearSummary = document.getElementById('hear-summary');
  const languageSelect = document.getElementById('language-select');

  let draft;
  try {
    draft = JSON.parse(sessionStorage.getItem(DRAFT_KEY));
  } catch (error) {
    draft = null;
  }
  if (!draft || !draft.description) {
    window.location.replace('/');
    return;
  }

  let coordinates = null;
  let photo = '';
  let submitting = false;
  let landmarkListening = null;
  let queuedLocalId = '';

  SadakVoice.initLanguageSelect(languageSelect);

  function saveDraft() {
    draft.landmark = landmarkInput.value.trim();
    draft.language = SadakVoice.getLanguage();
    sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
  }

  function categoryInHindi(category) {
    return {
      Pothole: 'gaddhe',
      Streetlight: 'streetlight',
      'Water leakage': 'paani ke leak',
      Garbage: 'kachra',
      'Road damage': 'tooti sadak',
      Other: 'sadak ki samasya',
    }[category] || 'sadak ki samasya';
  }

  function severityInHindi(severity) {
    return {
      Urgent: 'turant karne layak',
      High: 'bahut bada',
      Low: 'chhota',
      Normal: 'normal',
    }[severity] || 'normal';
  }

  function summaryText() {
    const place = draft.landmark || (coordinates ? 'Your current location' : 'Location not provided');
    if (SadakVoice.getLanguage() === 'hi-IN') {
      return `${place} par ${categoryInHindi(draft.category)} ki shikayat hai. Gambhirti: ${severityInHindi(draft.severity)}. Kya yeh sahi hai?`;
    }
    return `${place}: ${draft.category}. Severity: ${draft.severity}. Is this correct?`;
  }

  function renderSummary(shouldSpeak = false) {
    summary.textContent = summaryText();
    if (shouldSpeak) SadakVoice.speak(summary.textContent);
  }

  function setMessage(text, type = 'error') {
    confirmMessage.textContent = text;
    confirmMessage.className = type === 'error' ? 'notice notice-error' : 'notice notice-success';
  }

  function getLocation() {
    if (!navigator.geolocation) {
      locationStatus.textContent = 'GPS is unavailable. You can submit with a landmark.';
      return Promise.resolve();
    }

    return new Promise((resolve) => {
      navigator.geolocation.getCurrentPosition(
        (position) => {
          coordinates = {
            lat: Number(position.coords.latitude.toFixed(6)),
            lng: Number(position.coords.longitude.toFixed(6)),
          };
          locationStatus.textContent = `GPS found: ${coordinates.lat}, ${coordinates.lng}.`;
          resolve();
        },
        (error) => {
          const reason = error.code === 1
            ? 'Location permission denied.'
            : 'GPS location is unavailable.';
          locationStatus.textContent = draft.landmark
            ? `Landmark only: ${draft.landmark}. ${reason}`
            : `${reason} The complaint still works with a landmark.`;
          resolve();
        },
        { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 },
      );
    });
  }

  function askForLandmarkOnce() {
    if (coordinates || draft.landmark || draft.landmarkAsked) return;
    draft.landmarkAsked = true;
    saveDraft();
    followUp.hidden = false;
    SadakVoice.speak('Kaunsa landmark paas hai?');
  }

  function speakLandmark() {
    if (!SadakVoice.supported) {
      document.getElementById('landmark-transcript').textContent =
        'Speech input is not supported. Please type the landmark above.';
      landmarkInput.focus();
      return;
    }

    const landmarkTranscript = document.getElementById('landmark-transcript');
    landmarkTranscript.textContent = 'Listening for a landmark…';
    try {
      landmarkListening = SadakVoice.startRecognition({
        onStatus(text) {
          document.getElementById('landmark-transcript').textContent = text;
        },
        onText(text) {
          landmarkTranscript.textContent = text;
          landmarkInput.value = text;
        },
        onEnd(text) {
          landmarkListening = null;
          if (text) {
            landmarkInput.value = text;
            followUp.hidden = true;
            saveDraft();
            renderSummary();
          }
        },
        onError(error) {
          landmarkListening = null;
          const code = typeof error === 'string' ? error : error.name;
          landmarkTranscript.textContent = code === 'not-allowed' || code === 'NotAllowedError'
            ? 'Microphone permission was denied. Please type the landmark.'
            : (error.message || 'Could not hear the landmark. Please type it above.');
        },
      });
    } catch (error) {
      landmarkTranscript.textContent = error.message;
    }
  }

  function buildPayload() {
    const payload = {
      category: draft.category,
      severity: draft.severity,
      landmark: landmarkInput.value.trim(),
      description: draft.description,
      language: SadakVoice.getLanguage(),
    };
    if (coordinates) {
      payload.lat = coordinates.lat;
      payload.lng = coordinates.lng;
    }
    if (photo) payload.photo = photo;
    return payload;
  }

  async function checkDuplicate() {
    if (!coordinates || !navigator.onLine) return false;
    try {
      const query = new URLSearchParams({
        category: draft.category,
        lat: String(coordinates.lat),
        lng: String(coordinates.lng),
      });
      const response = await fetch(`/api/complaints/duplicate-check?${query}`);
      if (!response.ok) return false;
      const result = await response.json();
      if (!result.duplicate) return false;
      duplicateDialog.showModal();
      SadakVoice.speak('Is jagah par pehle se shikayat hai. Phir bhi bhejen?');
      return true;
    } catch (error) {
      return false;
    }
  }

  async function sendComplaint() {
    if (submitting) return;
    submitting = true;
    submitButton.disabled = true;
    setMessage('Submitting your complaint…', 'success');

    try {
      const result = await SadakOffline.sendComplaint(buildPayload());
      localStorage.setItem(
        LAST_COMPLAINT_KEY,
        JSON.stringify({
          id: result.id,
          queued: false,
          createdAt: result.complaint.createdAt,
        }),
      );
      sessionStorage.removeItem(DRAFT_KEY);
      window.location.assign('/success.html');
    } catch (error) {
      if (typeof error.status === 'number' && error.status < 500) {
        setMessage(error.message);
        submitButton.disabled = false;
        submitting = false;
        return;
      }

      try {
        const queued = SadakOffline.enqueueComplaint(buildPayload());
        queuedLocalId = queued.localId;
        offlineMessage.textContent =
          'Your complaint is saved on this device and will be sent automatically when you are back online.';
        offlinePanel.hidden = false;
        setMessage('', 'success');
        SadakVoice.speak(offlineMessage.textContent);
        submitButton.disabled = true;
      } catch (storageError) {
        setMessage('The complaint could not be saved for later. Please check browser storage and try again.');
        submitButton.disabled = false;
        submitting = false;
      }
    }
  }

  submitButton.addEventListener('click', async () => {
    const duplicate = await checkDuplicate();
    if (!duplicate) sendComplaint();
  });

  document.getElementById('duplicate-no').addEventListener('click', () => {
    duplicateDialog.close();
    setMessage('Complaint not sent. You can correct it or choose another spot.');
    submitButton.disabled = false;
  });

  document.getElementById('duplicate-yes').addEventListener('click', () => {
    duplicateDialog.close();
    sendComplaint();
  });

  landmarkInput.addEventListener('input', () => {
    saveDraft();
    if (landmarkInput.value.trim()) followUp.hidden = true;
    renderSummary();
  });

  document.getElementById('landmark-mic').addEventListener('click', () => {
    if (landmarkListening) landmarkListening.stop();
    else speakLandmark();
  });

  if (hearSummary) hearSummary.addEventListener('click', () => renderSummary(true));
  window.addEventListener('sadak:language-change', () => renderSummary());

  photoInput.addEventListener('change', async () => {
    const file = photoInput.files[0];
    if (!file) return;
    photoMessage.textContent = 'Compressing photo…';
    try {
      photo = await SadakPhoto.compressPhoto(file);
      photoPreview.src = photo;
      photoPreview.hidden = false;
      removePhoto.hidden = false;
      photoMessage.textContent = 'Photo ready. It will be included with your complaint.';
    } catch (error) {
      photo = '';
      photoMessage.textContent = error.message;
    }
  });

  removePhoto.addEventListener('click', () => {
    photo = '';
    photoInput.value = '';
    photoPreview.removeAttribute('src');
    photoPreview.hidden = true;
    removePhoto.hidden = true;
    photoMessage.textContent = 'Photo removed.';
  });

  document.addEventListener('sadak:queue-sent', (event) => {
    if (!queuedLocalId || event.detail.localId !== queuedLocalId) return;
    offlineMessage.textContent = `You are back online. Your complaint was sent as ${event.detail.id}.`;
    const statusLink = document.createElement('a');
    statusLink.className = 'button button-primary';
    statusLink.href = `/status?id=${encodeURIComponent(event.detail.id)}`;
    statusLink.textContent = 'Check complaint status';
    offlinePanel.appendChild(statusLink);
    SadakVoice.speak(offlineMessage.textContent);
  });

  transcript.textContent = draft.transcript;
  categoryChip.textContent = `Category: ${draft.category}`;
  severityChip.textContent = `Severity: ${draft.severity}`;
  landmarkInput.value = draft.landmark || '';
  renderSummary();
  submitButton.disabled = true;

  getLocation().then(() => {
    askForLandmarkOnce();
    renderSummary(true);
    submitButton.disabled = false;
  });
})();
