'use strict';

const express = require('express');
const crypto = require('node:crypto');
const { parseComplaint, CATEGORIES, SEVERITIES } = require('./parser');
const { defaultStore } = require('./store');

const PUBLIC_FIELDS = [
  'id',
  'category',
  'severity',
  'landmark',
  'status',
  'createdAt',
  'updatedAt',
  'adminNote',
];

function publicComplaint(complaint) {
  return Object.fromEntries(PUBLIC_FIELDS.map((field) => [field, complaint[field]]));
}

function haversineMeters(lat1, lng1, lat2, lng2) {
  const toRadians = (degrees) => (degrees * Math.PI) / 180;
  const earthRadius = 6371000;
  const latitudeDelta = toRadians(lat2 - lat1);
  const longitudeDelta = toRadians(lng2 - lng1);
  const a =
    Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(toRadians(lat1)) *
      Math.cos(toRadians(lat2)) *
      Math.sin(longitudeDelta / 2) ** 2;
  return earthRadius * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function safePasswordEqual(provided, expected) {
  if (typeof provided !== 'string') return false;
  const providedBuffer = Buffer.from(provided);
  const expectedBuffer = Buffer.from(expected);
  return (
    providedBuffer.length === expectedBuffer.length &&
    crypto.timingSafeEqual(providedBuffer, expectedBuffer)
  );
}

function stringField(value, name, { required = false, max = 500 } = {}) {
  if (value === undefined || value === null) {
    if (required) throw new Error(`${name} is required.`);
    return '';
  }
  if (typeof value !== 'string') throw new Error(`${name} must be text.`);
  const cleaned = value.trim();
  if (required && !cleaned) throw new Error(`${name} is required.`);
  if (cleaned.length > max) throw new Error(`${name} must be ${max} characters or fewer.`);
  return cleaned;
}

function coordinatePair(lat, lng) {
  if (lat === undefined && lng === undefined) return null;
  if (lat === null && lng === null) return null;
  if (typeof lat !== 'number' || typeof lng !== 'number') {
    throw new Error('Latitude and longitude must be numbers.');
  }
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    throw new Error('Latitude or longitude is outside the valid range.');
  }
  return {
    lat: Number(lat.toFixed(6)),
    lng: Number(lng.toFixed(6)),
  };
}

function isValidWavBase64(value) {
  if (typeof value !== 'string' || !value || value.length > 1300000) return false;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return false;
  const buffer = Buffer.from(value, 'base64');
  return (
    buffer.length >= 44 &&
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WAVE' &&
    buffer.readUInt16LE(20) === 1 &&
    buffer.readUInt16LE(22) === 1 &&
    buffer.readUInt32LE(24) === 16000
  );
}

function createRouter({
  store = defaultStore,
  adminPassword = process.env.ADMIN_PASSWORD || 'admin123',
  wisprFlowApiKey = process.env.WISPRFLOW_API_KEY || '',
  wisprFlowFetch = globalThis.fetch,
  now = Date.now,
} = {}) {
  const router = express.Router();
  const requestBuckets = new Map();
  const transcriptionBuckets = new Map();
  const RATE_LIMIT = 10;
  const RATE_WINDOW = 60 * 60 * 1000;

  function rateLimit(req, res, next) {
    const currentTime = now();
    const key = req.ip || req.socket.remoteAddress || 'unknown';
    const recent = (requestBuckets.get(key) || []).filter(
      (timestamp) => currentTime - timestamp < RATE_WINDOW,
    );

    if (recent.length >= RATE_LIMIT) {
      const retryAfter = Math.ceil((RATE_WINDOW - (currentTime - recent[0])) / 1000);
      res.set('Retry-After', String(retryAfter));
      return res.status(429).json({ error: 'Too many complaints. Please try again later.' });
    }

    recent.push(currentTime);
    requestBuckets.set(key, recent);
    next();
  }

  function requireAdmin(req, res, next) {
    if (!safePasswordEqual(req.get('x-admin-password'), adminPassword)) {
      return res.status(401).json({ error: 'Admin password is incorrect.' });
    }
    next();
  }

  router.get('/api/health', (req, res) => res.json({ ok: true }));

  router.get('/api/voice-config', (req, res) => {
    res.json({ wisprFlow: Boolean(wisprFlowApiKey) });
  });

  router.post('/api/transcribe', async (req, res) => {
    if (!wisprFlowApiKey) {
      return res.status(503).json({
        code: 'WISPRFLOW_NOT_CONFIGURED',
        error: 'Wispr Flow is not configured. Use browser speech or add WISPRFLOW_API_KEY.',
      });
    }

    let audio;
    let language;
    try {
      audio = stringField(req.body.audio, 'Audio', { required: true, max: 1300000 });
      language = stringField(req.body.language || 'en-IN', 'Language', { max: 10 });
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }
    if (!isValidWavBase64(audio)) {
      return res.status(400).json({ error: 'Audio must be base64 mono 16 kHz PCM WAV.' });
    }
    if (!['en-IN', 'hi-IN'].includes(language)) {
      return res.status(400).json({ error: 'Invalid language.' });
    }

    const currentTime = now();
    const key = req.ip || req.socket.remoteAddress || 'unknown';
    const recent = (transcriptionBuckets.get(key) || []).filter(
      (timestamp) => currentTime - timestamp < RATE_WINDOW,
    );
    if (recent.length >= 30) {
      return res.status(429).json({ error: 'Too many transcription requests. Please try again later.' });
    }
    recent.push(currentTime);
    transcriptionBuckets.set(key, recent);

    try {
      const response = await wisprFlowFetch('https://platform-api.wisprflow.ai/api/v1/dash/api', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${wisprFlowApiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          audio,
          language: language === 'hi-IN' ? ['hi'] : ['en', 'hi'],
          context: {
            app: { name: 'Sadak Saathi', type: 'other' },
            dictionary_context: ['gaddha', 'sadak', 'paani', 'kachra', 'batti', 'sector'],
          },
        }),
        signal: AbortSignal.timeout(30000),
      });

      if (!response.ok) {
        console.warn(`Wispr Flow transcription failed with upstream status ${response.status}.`);
        return res.status(502).json({ error: 'Wispr Flow could not transcribe the audio. Please try again.' });
      }

      const result = await response.json();
      if (typeof result.text !== 'string' || !result.text.trim()) {
        return res.status(502).json({ error: 'Wispr Flow returned no transcript. Please try again.' });
      }
      res.json({
        text: result.text.trim().slice(0, 500),
        detectedLanguage: result.detected_language || null,
        provider: 'wispr-flow',
      });
    } catch (error) {
      console.warn('Wispr Flow transcription request failed.');
      res.status(502).json({ error: 'Wispr Flow is unavailable. Please use browser speech or try again.' });
    }
  });

  router.post('/api/parse', (req, res) => {
    const text = stringField(req.body.text, 'Text', { required: true });
    res.json(parseComplaint(text));
  });

  // The browser uses this before submitting to warn about nearby recent reports.
  router.get('/api/complaints/duplicate-check', (req, res) => {
    const category = stringField(req.query.category, 'Category', { required: true });
    if (!CATEGORIES.includes(category)) return res.status(400).json({ error: 'Invalid category.' });

    let coordinates;
    try {
      coordinates = coordinatePair(Number(req.query.lat), Number(req.query.lng));
    } catch (error) {
      return res.status(400).json({ error: 'Valid latitude and longitude are required.' });
    }
    if (!coordinates) {
      return res.status(400).json({ error: 'Valid latitude and longitude are required.' });
    }

    const cutoff = now() - 7 * 24 * 60 * 60 * 1000;
    const duplicate = store.getAll().some((complaint) => {
      if (complaint.category !== category) return false;
      if (typeof complaint.lat !== 'number' || typeof complaint.lng !== 'number') return false;
      const createdAt = Date.parse(complaint.createdAt);
      return (
        createdAt >= cutoff &&
        haversineMeters(coordinates.lat, coordinates.lng, complaint.lat, complaint.lng) <= 100
      );
    });

    res.json({ duplicate });
  });

  router.post('/api/complaints', rateLimit, (req, res) => {
    try {
      const category = stringField(req.body.category, 'Category', { required: true });
      const severity = stringField(req.body.severity, 'Severity', { required: true });
      if (!CATEGORIES.includes(category)) throw new Error('Invalid category.');
      if (!SEVERITIES.includes(severity)) throw new Error('Invalid severity.');

      const description = stringField(req.body.description, 'Description', { required: true });
      const landmark = stringField(req.body.landmark || '', 'Landmark', { max: 120 });
      const language = stringField(req.body.language || 'en-IN', 'Language', { max: 10 });
      if (!['en-IN', 'hi-IN'].includes(language)) throw new Error('Invalid language.');

      const coordinates = coordinatePair(req.body.lat, req.body.lng);
      let photo = '';
      if (req.body.photo !== undefined && req.body.photo !== null && req.body.photo !== '') {
        photo = stringField(req.body.photo, 'Photo');
        if (!photo.startsWith('data:image/jpeg;base64,')) {
          throw new Error('Photo must be a base64 JPEG image.');
        }
        const encoded = photo.slice('data:image/jpeg;base64,'.length);
        if (!encoded || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
          throw new Error('Photo is not valid base64 JPEG data.');
        }
        if (photo.length > 1024 * 1024) {
          throw new Error('Photo must be 1 MB or smaller after compression.');
        }
      }

      const complaints = store.getAll();
      let id;
      do {
        id = `SS-${new Date(now()).getFullYear()}-${crypto.randomInt(0, 1000000)
          .toString()
          .padStart(6, '0')}`;
      } while (complaints.some((complaint) => complaint.id === id));

      const timestamp = new Date(now()).toISOString();
      const complaint = {
        id,
        category,
        severity,
        landmark,
        description,
        ...(coordinates || {}),
        language,
        photo,
        status: 'Pending',
        adminNote: '',
        createdAt: timestamp,
        updatedAt: timestamp,
      };

      complaints.push(complaint);
      store.saveAll(complaints);
      res.status(201).json({ id, complaint });
    } catch (error) {
      res.status(400).json({ error: error.message });
    }
  });

  router.get('/api/complaints/:id', (req, res) => {
    const complaint = store.getById(String(req.params.id).toUpperCase());
    if (!complaint) return res.status(404).json({ error: 'Complaint not found.' });
    res.json(publicComplaint(complaint));
  });

  router.get('/api/admin/complaints', requireAdmin, (req, res) => {
    const complaints = store
      .getAll()
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .slice(0, 200);
    res.json({ complaints });
  });

  router.patch('/api/admin/complaints/:id', requireAdmin, (req, res) => {
    if (req.body.status === undefined && req.body.adminNote === undefined) {
      return res.status(400).json({ error: 'Provide a status or admin note.' });
    }

    try {
      const complaints = store.getAll();
      const index = complaints.findIndex(
        (complaint) => complaint.id === String(req.params.id).toUpperCase(),
      );
      if (index === -1) return res.status(404).json({ error: 'Complaint not found.' });

      if (req.body.status !== undefined) {
        const status = stringField(req.body.status, 'Status', { required: true });
        if (!['Pending', 'In review', 'Resolved', 'Rejected'].includes(status)) {
          throw new Error('Invalid status.');
        }
        complaints[index].status = status;
      }
      if (req.body.adminNote !== undefined) {
        complaints[index].adminNote = stringField(req.body.adminNote, 'Admin note', { max: 500 });
      }

      complaints[index].updatedAt = new Date(now()).toISOString();
      store.saveAll(complaints);
      res.json({ complaint: complaints[index] });
    } catch (error) {
      res.status(400).json({ error: error.message });
    }
  });

  return router;
}

module.exports = {
  createRouter,
  haversineMeters,
  publicComplaint,
};
