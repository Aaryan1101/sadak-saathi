(function () {
  'use strict';

  const form = document.getElementById('status-form');
  const input = document.getElementById('complaint-id');
  const micButton = document.getElementById('status-mic');
  const message = document.getElementById('status-message');
  const transcript = document.getElementById('status-transcript');
  const result = document.getElementById('status-result');
  const languageSelect = document.getElementById('language-select');
  let listening = null;
  let currentComplaint = null;

  SadakVoice.initLanguageSelect(languageSelect);

  function normalizeId(value) {
    const cleaned = String(value || '')
      .toUpperCase()
      .replace(/[–—]/g, '-')
      .replace(/\b(?:DASH|HYPHEN)\b/g, '-')
      .replace(/\bS\s+S\b/g, 'SS');
    const digits = cleaned.replace(/\D/g, '');
    if (digits.length === 10) return `SS-${digits.slice(0, 4)}-${digits.slice(4)}`;
    return cleaned.replace(/\s+/g, '');
  }

  function statusClass(status) {
    return {
      Pending: 'status-pending',
      'In review': 'status-in-review',
      Resolved: 'status-resolved',
      Rejected: 'status-rejected',
    }[status] || 'status-pending';
  }

  function formatDate(value) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? value : date.toLocaleString('en-IN');
  }

  function summaryText() {
    if (!currentComplaint) return '';
    const note = currentComplaint.adminNote ? ` Admin note: ${currentComplaint.adminNote}.` : '';
    if (SadakVoice.getLanguage() === 'hi-IN') {
      return `Shikayat ${currentComplaint.id} ki sthiti ${currentComplaint.status} hai.${note}`;
    }
    return `Complaint ${currentComplaint.id} is ${currentComplaint.status}.${note}`;
  }

  function renderComplaint(complaint, shouldSpeak = true) {
    currentComplaint = complaint;
    result.className = `status-card ${statusClass(complaint.status)}`;
    result.hidden = false;
    document.getElementById('result-status').textContent = complaint.status;
    document.getElementById('result-id').textContent = complaint.id;
    document.getElementById('result-category').textContent = complaint.category;
    document.getElementById('result-severity').textContent = complaint.severity;
    document.getElementById('result-landmark').textContent = complaint.landmark || 'Not provided';
    document.getElementById('result-created').textContent = formatDate(complaint.createdAt);
    document.getElementById('result-updated').textContent = formatDate(complaint.updatedAt);
    document.getElementById('result-note').textContent = complaint.adminNote || 'No admin note yet.';
    document.getElementById('result-summary').textContent = summaryText();
    message.textContent = '';
    if (shouldSpeak) SadakVoice.speak(summaryText());
  }

  async function lookup() {
    const id = normalizeId(input.value);
    input.value = id;
    if (!/^SS-\d{4}-\d{6}$/.test(id)) {
      message.textContent = 'Enter a complaint number in the format SS-YYYY-NNNNNN.';
      SadakVoice.speak(message.textContent);
      result.hidden = true;
      return;
    }

    message.textContent = 'Checking status…';
    try {
      const response = await fetch(`/api/complaints/${encodeURIComponent(id)}`);
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Could not check the complaint.');
      renderComplaint(data);
    } catch (error) {
      result.hidden = true;
      message.textContent = error.message;
      SadakVoice.speak(error.message);
    }
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    lookup();
  });

  micButton.addEventListener('click', () => {
    if (listening) {
      listening.stop();
      return;
    }
    if (!SadakVoice.supported) {
      message.textContent = 'Speech recognition is not supported here. Please type the number above.';
      input.focus();
      return;
    }

    transcript.hidden = false;
    transcript.textContent = 'Listening for your complaint number…';
    try {
      listening = SadakVoice.startRecognition({
        onStatus(text) {
          transcript.hidden = false;
          transcript.textContent = text;
        },
        onText(text) {
          transcript.textContent = text;
          input.value = normalizeId(text);
        },
        onEnd(text) {
          listening = null;
          if (text) {
            input.value = normalizeId(text);
            lookup();
          } else {
            message.textContent = 'No number was heard. Please type it above.';
          }
        },
        onError(error) {
          listening = null;
          const code = typeof error === 'string' ? error : error.name;
          transcript.textContent = code === 'not-allowed' || code === 'NotAllowedError'
            ? 'Microphone permission was denied. Please type the number.'
            : (error.message || 'Speech input did not work. Please type the number.');
        },
      });
    } catch (error) {
      message.textContent = error.message;
    }
  });

  window.addEventListener('sadak:language-change', () => {
    if (currentComplaint) renderComplaint(currentComplaint, true);
  });

  const requestedId = new URLSearchParams(window.location.search).get('id');
  if (requestedId) {
    input.value = normalizeId(requestedId);
    lookup();
  }
})();
