(function () {
  'use strict';

  const SAMPLE_RATE = 16000;
  const SILENCE_TIMEOUT_MS = 8000; // waiting for the person to start
  const POST_SPEECH_SILENCE_MS = 2200; // pause that means "I am done"
  const MAX_RECORDING_MS = 20000;

  function encodeWav(audioBuffer) {
    const sampleCount = audioBuffer.length;
    const buffer = new ArrayBuffer(44 + sampleCount * 2);
    const view = new DataView(buffer);

    function writeText(offset, text) {
      for (let index = 0; index < text.length; index += 1) {
        view.setUint8(offset + index, text.charCodeAt(index));
      }
    }

    writeText(0, 'RIFF');
    view.setUint32(4, 36 + sampleCount * 2, true);
    writeText(8, 'WAVE');
    writeText(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, SAMPLE_RATE, true);
    view.setUint32(28, SAMPLE_RATE * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeText(36, 'data');
    view.setUint32(40, sampleCount * 2, true);

    const samples = audioBuffer.getChannelData(0);
    let offset = 44;
    for (let index = 0; index < sampleCount; index += 1) {
      const sample = Math.max(-1, Math.min(1, samples[index]));
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      offset += 2;
    }
    return buffer;
  }

  function bufferToBase64(buffer) {
    const bytes = new Uint8Array(buffer);
    let binary = '';
    const chunkSize = 0x8000;
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
    }
    return window.btoa(binary);
  }

  async function blobToWavBase64(blob) {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    const OfflineContextClass = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    if (!AudioContextClass || !OfflineContextClass) {
      throw new Error('Audio conversion is not supported in this browser.');
    }

    const decodeContext = new AudioContextClass();
    let decoded;
    try {
      decoded = await decodeContext.decodeAudioData(await blob.arrayBuffer());
    } finally {
      decodeContext.close().catch(() => {});
    }

    if (!decoded.duration) throw new Error('No audio was recorded.');
    const frameCount = Math.max(1, Math.ceil(decoded.duration * SAMPLE_RATE));
    const offlineContext = new OfflineContextClass(1, frameCount, SAMPLE_RATE);
    const source = offlineContext.createBufferSource();
    source.buffer = decoded;
    source.connect(offlineContext.destination);
    source.start();
    const rendered = await offlineContext.startRendering();
    return bufferToBase64(encodeWav(rendered));
  }

  function label(key) {
    return window.SadakI18n ? window.SadakI18n.t(key) : key;
  }

  function supported() {
    return Boolean(
      window.isSecureContext &&
      navigator.mediaDevices &&
      navigator.mediaDevices.getUserMedia &&
      window.MediaRecorder,
    );
  }

  function preferredMimeType() {
    if (!MediaRecorder.isTypeSupported) return '';
    const candidates = [
      'audio/webm;codecs=opus',
      'audio/webm',
      'audio/mp4',
      'audio/ogg;codecs=opus',
    ];
    return candidates.find((type) => MediaRecorder.isTypeSupported(type)) || '';
  }

  function start({ language, onStatus, onText, onEnd, onError }) {
    if (!supported()) {
      throw new Error('Wispr Flow recording needs HTTPS or localhost and a browser with MediaRecorder.');
    }

    let stream = null;
    let recorder = null;
    let audioContext = null;
    let animationFrame = null;
    let silenceTimer = null;
    let maximumTimer = null;
    let chunks = [];
    let stopRequested = false;
    let finished = false;
    let heardSpeech = false;

    function cleanup() {
      window.clearTimeout(silenceTimer);
      window.clearTimeout(maximumTimer);
      if (animationFrame !== null) window.cancelAnimationFrame(animationFrame);
      if (stream) stream.getTracks().forEach((track) => track.stop());
      if (audioContext) audioContext.close().catch(() => {});
    }

    function fail(error) {
      if (finished) return;
      finished = true;
      cleanup();
      const message = error && error.message ? error.message : 'Wispr Flow recording failed.';
      if (onStatus) onStatus(message);
      if (onError) onError(error);
    }

    function stopRecorder() {
      if (recorder && recorder.state !== 'inactive') recorder.stop();
    }

    async function processRecording() {
      try {
        const mimeType = recorder.mimeType || 'audio/webm';
        const blob = new Blob(chunks, { type: mimeType });
        cleanup();
        if (!blob.size) throw new Error('No audio was recorded. Please try again.');

        if (onStatus) onStatus(label('mic.working'));
        const audio = await blobToWavBase64(blob);
        if (onStatus) onStatus(label('mic.working'));

        const response = await fetch('/api/transcribe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ audio, language }),
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || 'Wispr Flow could not transcribe the audio.');

        const text = String(data.text || '').trim();
        if (!text) throw new Error('Wispr Flow returned no transcript. Please try again.');
        finished = true;
        if (onText) onText(text, false);
        if (onEnd) onEnd(text);
      } catch (error) {
        fail(error);
      }
    }

    const handle = {
      stop() {
        stopRequested = true;
        stopRecorder();
      },
    };

    async function run() {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });
        if (stopRequested) {
          cleanup();
          finished = true;
          if (onEnd) onEnd('');
          return;
        }

        const mimeType = preferredMimeType();
        recorder = new MediaRecorder(stream, mimeType ? { mimeType } : {});
        chunks = [];
        recorder.addEventListener('dataavailable', (event) => {
          if (event.data.size) chunks.push(event.data);
        });
        recorder.addEventListener('stop', processRecording);
        recorder.addEventListener('error', () => fail(new Error('The audio recorder failed.')));

        const AudioContextClass = window.AudioContext || window.webkitAudioContext;
        audioContext = new AudioContextClass();
        await audioContext.resume();
        const source = audioContext.createMediaStreamSource(stream);
        const analyser = audioContext.createAnalyser();
        analyser.fftSize = 2048;
        source.connect(analyser);
        const samples = new Uint8Array(analyser.fftSize);

        function monitorSilence() {
          if (finished) return;
          analyser.getByteTimeDomainData(samples);
          let energy = 0;
          for (let index = 0; index < samples.length; index += 1) {
            const normalized = (samples[index] - 128) / 128;
            energy += normalized * normalized;
          }
          const rms = Math.sqrt(energy / samples.length);
          if (window.SadakVoice && window.SadakVoice.setLevel) window.SadakVoice.setLevel(rms * 5);
          if (rms > 0.025) {
            heardSpeech = true;
            window.clearTimeout(silenceTimer);
            silenceTimer = null;
          } else if (silenceTimer === null) {
            silenceTimer = window.setTimeout(stopRecorder, heardSpeech ? POST_SPEECH_SILENCE_MS : SILENCE_TIMEOUT_MS);
          }
          animationFrame = window.requestAnimationFrame(monitorSilence);
        }

        recorder.start(250);
        maximumTimer = window.setTimeout(stopRecorder, MAX_RECORDING_MS);
        animationFrame = window.requestAnimationFrame(monitorSilence);
        if (onStatus) onStatus(label('mic.listening'));
      } catch (error) {
        fail(error);
      }
    }

    run();
    return handle;
  }

  window.SadakWispr = {
    supported,
    start,
  };
})();
