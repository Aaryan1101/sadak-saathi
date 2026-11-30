(function () {
  'use strict';

  const LAST_COMPLAINT_KEY = 'sadakSaathi:lastComplaint';
  const number = document.getElementById('complaint-number');
  const spoken = document.getElementById('success-spoken');
  const message = document.getElementById('success-message');
  const statusLink = document.getElementById('status-link');
  const hearNumber = document.getElementById('hear-number');
  const languageSelect = document.getElementById('language-select');

  SadakVoice.initLanguageSelect(languageSelect);

  let lastComplaint = null;
  try {
    lastComplaint = JSON.parse(localStorage.getItem(LAST_COMPLAINT_KEY));
  } catch (error) {
    lastComplaint = null;
  }

  function spokenId(id) {
    return id.replace(/-/g, ' ').replace(/(\d)(?=\d)/g, '$1 ');
  }

  function render(shouldSpeak = true) {
    if (!lastComplaint) {
      document.getElementById('success-title').textContent = 'No complaint number yet';
      number.textContent = '—';
      spoken.textContent = 'Report a complaint first to receive a tracking number.';
      statusLink.hidden = true;
      if (hearNumber) hearNumber.hidden = true;
      return;
    }

    if (lastComplaint.queued) {
      document.getElementById('success-title').textContent = 'Complaint queued';
      document.getElementById('success-line').textContent = 'Saved on this device';
      number.textContent = lastComplaint.localId;
      spoken.textContent = 'Your complaint is saved and will be sent automatically when you are back online.';
      statusLink.hidden = true;
      message.textContent = 'You will receive an SS complaint number after it is sent.';
    } else {
      document.getElementById('success-title').textContent = 'Complaint received';
      document.getElementById('success-line').textContent = 'Yeh number save kar lijiye';
      number.textContent = lastComplaint.id;
      spoken.textContent = `Complaint number ${spokenId(lastComplaint.id)}. Yeh number save kar lijiye.`;
      statusLink.hidden = false;
      statusLink.href = `/status?id=${encodeURIComponent(lastComplaint.id)}`;
      message.textContent = '';
    }

    if (shouldSpeak) SadakVoice.speak(spoken.textContent);
  }

  if (hearNumber) hearNumber.addEventListener('click', () => render(true));

  document.addEventListener('sadak:queue-sent', () => {
    try {
      lastComplaint = JSON.parse(localStorage.getItem(LAST_COMPLAINT_KEY));
    } catch (error) {
      return;
    }
    render(true);
  });

  render();
})();
