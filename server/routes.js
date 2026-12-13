'use strict';

const express = require('express');
const crypto = require('node:crypto');
const { parseComplaint, CATEGORIES, SEVERITIES } = require('../shared/parser');
const { extractComplaintRef } = require('../shared/spoken');
const domain = require('./domain');
const { createAccounts, AccountError } = require('./accounts');
const { createAuth } = require('./auth');
const { createLimiter, limitMiddleware, clientKey } = require('./limits');
const { createDispatcher } = require('./alerts');
const { mountSafety } = require('./safety');
const { createRoadCheck } = require('./roads');
const { createMunicipal, mapMunicipalStatus } = require('./municipal');

const { STATUSES, LANGUAGES, publicComplaint, adminComplaint, departmentFor } = domain;
const EVENT_NAMES = [
  'voice_start', 'voice_text', 'voice_error', 'text_fallback', 'followup', 'confirm_view',
  'submit', 'queued', 'status_lookup', 'status_voice',
];
const PROVIDERS = ['browser', 'wispr', 'android', 'text'];
const HOUR = 60 * 60 * 1000;
const MAX_PHOTO_DATA_URL = 1024 * 1024;

function haversineMeters(lat1, lng1, lat2, lng2) {
  const toRadians = (degrees) => (degrees * Math.PI) / 180;
  const earthRadius = 6371000;
  const latitudeDelta = toRadians(lat2 - lat1);
  const longitudeDelta = toRadians(lng2 - lng1);
  const a =
    Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(toRadians(lat1)) * Math.cos(toRadians(lat2)) * Math.sin(longitudeDelta / 2) ** 2;
  return earthRadius * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

class InputError extends Error {}

function stringField(value, name, { required = false, max = 500 } = {}) {
  if (value === undefined || value === null) {
    if (required) throw new InputError(`${name} is required.`);
    return '';
  }
  if (typeof value !== 'string') throw new InputError(`${name} must be text.`);
  const cleaned = value.trim();
  if (required && !cleaned) throw new InputError(`${name} is required.`);
  if (cleaned.length > max) throw new InputError(`${name} must be ${max} characters or fewer.`);
  return cleaned;
}

function coordinatePair(lat, lng) {
  if ((lat === undefined || lat === null) && (lng === undefined || lng === null)) return null;
  if (typeof lat !== 'number' || typeof lng !== 'number') {
    throw new InputError('Latitude and longitude must be numbers.');
  }
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    throw new InputError('Latitude or longitude is outside the valid range.');
  }
  return { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) };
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

/** Returns a Buffer for a valid JPEG data URL, or null when no photo was sent. */
function decodePhoto(value) {
  if (value === undefined || value === null || value === '') return null;
  const photo = stringField(value, 'Photo', { max: MAX_PHOTO_DATA_URL });
  const prefix = 'data:image/jpeg;base64,';
  if (!photo.startsWith(prefix)) throw new InputError('Photo must be a base64 JPEG image.');
  const encoded = photo.slice(prefix.length);
  if (!encoded || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) throw new InputError('Photo is not valid base64 JPEG data.');
  const buffer = Buffer.from(encoded, 'base64');
  // The magic bytes prove it is really a JPEG, not arbitrary data with an image label.
  if (buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8 || buffer[2] !== 0xff) {
    throw new InputError('Photo is not a valid JPEG image.');
  }
  return buffer;
}

function normalizePhone(value) {
  const raw = stringField(value, 'Phone', { max: 20 });
  if (!raw) return '';
  const digits = raw.replace(/[^\d]/g, '');
  const national = digits.length === 12 && digits.startsWith('91') ? digits.slice(2) : digits;
  if (!/^[6-9]\d{9}$/.test(national)) throw new InputError('Enter a valid 10-digit Indian mobile number, or leave it empty.');
  return national;
}

function csvCell(value) {
  let text = value === null || value === undefined ? '' : String(value);
  // Spreadsheet formula injection: a citizen-typed "=HYPERLINK(...)" must stay text.
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

function createRouter({
  store,
  adminPassword = process.env.ADMIN_PASSWORD || 'admin123',
  sessionSecret = process.env.SESSION_SECRET || undefined,
  wisprFlowApiKey = process.env.WISPRFLOW_API_KEY || '',
  wisprFlowFetch = globalThis.fetch,
  municipalWebhookUrl = process.env.MUNICIPAL_WEBHOOK_URL || '',
  municipalSecret = process.env.MUNICIPAL_WEBHOOK_SECRET || '',
  municipalFetch = globalThis.fetch,
  alertWebhookUrl = process.env.ALERT_WEBHOOK_URL || '',
  alertWebhookSecret = process.env.ALERT_WEBHOOK_SECRET || '',
  alertFetch = globalThis.fetch,
  alertSleep,
  publicBaseUrl = process.env.PUBLIC_BASE_URL || '',
  createLimit = Number(process.env.COMPLAINTS_PER_HOUR) || 30,
  crowdThreshold = Number(process.env.CROWD_THRESHOLD) || 3,
  mapTileUrl = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  roadCheck: roadCheckOption,
  potholeMinPhones = Number(process.env.POTHOLE_MIN_PHONES) || 3,
  now = Date.now,
} = {}) {
  if (!store) throw new Error('createRouter requires a store.');
  const roadCheck = roadCheckOption || createRoadCheck({ now });
  const router = express.Router();
  const auth = createAuth({ password: adminPassword, secret: sessionSecret, now });
  const accounts = createAccounts({ directory: store.directory, secret: sessionSecret, now });
  const authLimiter = createLimiter({ limit: 20, windowMs: 15 * 60 * 1000, now });
  const municipal = createMunicipal({
    store,
    url: municipalWebhookUrl,
    secret: municipalSecret,
    fetchImpl: municipalFetch,
    now,
    publicBaseUrl,
  });

  // Carrier-grade NAT puts many phones behind one IP, so limits are generous
  // and tuned per action instead of one tight global cap.
  const createLimiterInstance = createLimiter({ limit: createLimit, windowMs: HOUR, now });
  const transcribeLimiter = createLimiter({ limit: 60, windowMs: HOUR, now });
  const lookupLimiter = createLimiter({ limit: 120, windowMs: 10 * 60 * 1000, now });
  const actionLimiter = createLimiter({ limit: 60, windowMs: HOUR, now });
  const eventLimiter = createLimiter({ limit: 300, windowMs: HOUR, now });
  const loginLimiter = createLimiter({ limit: 8, windowMs: 15 * 60 * 1000, now });
  const callbackLimiter = createLimiter({ limit: 600, windowMs: HOUR, now });
  const signalLimiter = createLimiter({ limit: 40, windowMs: HOUR, now });
  const votes = new Set();

  const defaultPassword = adminPassword === 'admin123';

  function requireAdmin(req, res, next) {
    if (!auth.authorize(req)) return res.status(401).json({ error: 'Admin login is required.' });
    next();
  }

  function recordVote(req, id, kind) {
    const key = `${clientKey(req)}|${id}|${kind}`;
    if (votes.has(key)) return false;
    if (votes.size > 50000) votes.clear();
    votes.add(key);
    return true;
  }

  function lookupRef(raw) {
    const ref = extractComplaintRef(String(raw || ''));
    if (ref) return ref;
    const id = String(raw || '').toUpperCase();
    return /^SS-\d{4}-\d{6}$/.test(id) ? { id } : null;
  }

  function tokenMatches(complaint, token) {
    if (typeof token !== 'string' || !complaint.tokenHash) return false;
    const provided = crypto.createHash('sha256').update(token).digest();
    return crypto.timingSafeEqual(provided, Buffer.from(complaint.tokenHash, 'hex'));
  }

  function stamp() {
    return new Date(now()).toISOString();
  }

  const validDeviceId = (value) => typeof value === 'string' && /^[\w-]{8,40}$/.test(value);

  /**
   * Records one person's "there is a problem here" (a filed complaint, a "me too" or a bare flag),
   * then raises open complaints at that spot once enough different people agree.
   * Returns how many distinct people have flagged the spot.
   */
  // A hashed network id, so one network cannot pose as a crowd (see domain.countPeople).
  const netOf = (req) => crypto.createHash('sha256').update(`${sessionSecret || 'sadak-saathi'}|${req.ip}`).digest('hex').slice(0, 10);

  function recordSignal({ category, lat, lng, deviceId, kind, net }) {
    if (!validDeviceId(deviceId) || typeof lat !== 'number' || typeof lng !== 'number') return 0;
    const current = now();
    const already = store.getSignals().some((signal) => signal.id === deviceId && signal.category === category
      && current - signal.t < 24 * HOUR && domain.distanceMeters(lat, lng, signal.lat, signal.lng) <= domain.SIGNAL_RADIUS_M);
    if (!already) store.addSignal({ t: current, id: deviceId, category, lat: Number(lat.toFixed(4)), lng: Number(lng.toFixed(4)), kind, net });
    const people = domain.distinctReporters(store.getSignals(), category, lat, lng, current);
    if (people >= crowdThreshold) {
      store.getAll()
        .filter((complaint) => domain.isOpen(complaint) && complaint.category === category && typeof complaint.lat === 'number'
          && domain.distanceMeters(lat, lng, complaint.lat, complaint.lng) <= domain.SIGNAL_RADIUS_M
          && !complaint.crowdEscalated && ['Low', 'Normal'].includes(complaint.severity))
        .forEach((complaint) => {
          store.update(complaint.id, (draft) => {
            const timestamp = stamp();
            draft.severity = 'High';
            draft.crowdEscalated = true;
            draft.updatedAt = timestamp;
            draft.history.push({ at: timestamp, status: draft.status, note: `Priority raised automatically: ${people} different citizens flagged this spot.`, by: 'system' });
          });
        });
    }
    return people;
  }

  // ---- Health and configuration -------------------------------------------------

  router.get('/api/health', (req, res) => res.json({ ok: true }));

  router.get('/api/voice-config', (req, res) => {
    res.json({
      wisprFlow: Boolean(wisprFlowApiKey),
      municipalConnected: municipal.enabled,
      languages: LANGUAGES,
      mapTileUrl,
    });
  });

  // ---- Voice ----------------------------------------------------------------------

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
    if (!LANGUAGES.includes(language)) return res.status(400).json({ error: 'Invalid language.' });

    const limit = transcribeLimiter.hit(clientKey(req));
    if (!limit.allowed) {
      res.set('Retry-After', String(limit.retryAfter));
      return res.status(429).json({ error: 'Too many transcription requests. Please try again later.' });
    }

    try {
      const code = language.slice(0, 2);
      const response = await wisprFlowFetch('https://platform-api.wisprflow.ai/api/v1/dash/api', {
        method: 'POST',
        headers: { Authorization: `Bearer ${wisprFlowApiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          audio,
          language: code === 'en' ? ['en', 'hi'] : [code],
          context: {
            app: { name: 'Sadak Saathi', type: 'other' },
            dictionary_context: ['gaddha', 'sadak', 'paani', 'kachra', 'batti', 'sector', 'nagar', 'chowk'],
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

  // The phone parses locally with the same shared parser; this endpoint serves
  // other clients and keeps the server the single source of truth in tests.
  router.post('/api/parse', (req, res) => {
    try {
      res.json(parseComplaint(stringField(req.body.text, 'Text', { required: true })));
    } catch (error) {
      res.status(400).json({ error: error.message });
    }
  });

  // Anonymous funnel events: no IP, no text, no coordinates, just step names and timings.
  router.post('/api/events', limitMiddleware(eventLimiter, 'Too many events.'), (req, res) => {
    const { name, sid, lang, provider, ms } = req.body || {};
    if (!EVENT_NAMES.includes(name) || typeof sid !== 'string' || !/^[\w-]{6,40}$/.test(sid)) {
      return res.status(400).json({ error: 'Invalid event.' });
    }
    store.addEvent({
      name,
      sid,
      lang: LANGUAGES.includes(lang) ? lang : undefined,
      provider: PROVIDERS.includes(provider) ? provider : undefined,
      ms: Number.isFinite(ms) && ms >= 0 && ms <= 3600000 ? Math.round(ms) : undefined,
      t: now(),
    });
    res.status(204).end();
  });

  // ---- Citizen complaints ---------------------------------------------------------

  // Open complaints nearby, whatever their age: a pothole reported a month ago and
  // still open is exactly the one a new reporter should support instead of repeating.
  router.get('/api/complaints/duplicate-check', limitMiddleware(lookupLimiter, 'Too many requests.'), (req, res) => {
    let category;
    let coordinates;
    try {
      category = stringField(req.query.category, 'Category', { required: true });
      if (!CATEGORIES.includes(category)) throw new InputError('Invalid category.');
      coordinates = coordinatePair(Number(req.query.lat), Number(req.query.lng));
    } catch (error) {
      return res.status(400).json({ error: error instanceof InputError && /Category/.test(error.message) ? error.message : 'Valid latitude and longitude are required.' });
    }
    if (!coordinates) return res.status(400).json({ error: 'Valid latitude and longitude are required.' });

    const nearby = store
      .getAll()
      .filter((complaint) => complaint.category === category && domain.isOpen(complaint) && typeof complaint.lat === 'number')
      .map((complaint) => ({
        complaint,
        distance: haversineMeters(coordinates.lat, coordinates.lng, complaint.lat, complaint.lng),
      }))
      .filter((item) => item.distance <= 100)
      .sort((a, b) => a.distance - b.distance)
      .slice(0, 3)
      .map(({ complaint, distance }) => ({
        id: complaint.id,
        status: complaint.status,
        landmark: complaint.landmark,
        supporters: complaint.supporters || 0,
        createdAt: complaint.createdAt,
        distanceMeters: Math.round(distance),
      }));

    res.json({ duplicate: nearby.length > 0, nearby });
  });

  router.post('/api/complaints', limitMiddleware(createLimiterInstance, 'Too many complaints from this network. Please try again later.'), (req, res) => {
    try {
      const body = req.body || {};
      const category = stringField(body.category, 'Category', { required: true });
      const severity = stringField(body.severity, 'Severity', { required: true });
      if (!CATEGORIES.includes(category)) throw new InputError('Invalid category.');
      if (!SEVERITIES.includes(severity)) throw new InputError('Invalid severity.');

      const description = stringField(body.description, 'Description', { required: true });
      const landmark = stringField(body.landmark || '', 'Landmark', { max: 120 });
      const language = stringField(body.language || 'en-IN', 'Language', { max: 10 });
      if (!LANGUAGES.includes(language)) throw new InputError('Invalid language.');
      const inputMode = body.inputMode === 'text' ? 'text' : 'voice';
      const provider = PROVIDERS.includes(body.provider) ? body.provider : inputMode === 'text' ? 'text' : 'browser';

      const coordinates = coordinatePair(body.lat, body.lng);
      const pinSource = ['gps', 'map', 'reminder'].includes(body.pinSource) ? body.pinSource : 'gps';
      // A crew has to be able to find the spot: GPS, a landmark, or both.
      if (!coordinates && !landmark) {
        throw new InputError('Add a landmark or allow location so the crew can find the spot.');
      }
      const accuracy = typeof body.accuracy === 'number' && body.accuracy >= 0 && body.accuracy < 100000 ? Math.round(body.accuracy) : undefined;
      const citizen = accounts.fromRequest(req);
      const contactName = citizen ? citizen.name : stringField(body.contactName || '', 'Name', { max: 60 });
      const contactPhone = citizen ? citizen.phone : normalizePhone(body.contactPhone || '');
      const photoBuffer = decodePhoto(body.photo);

      let id;
      do {
        id = `SS-${new Date(now()).getFullYear()}-${crypto.randomInt(0, 1000000).toString().padStart(6, '0')}`;
      } while (store.getById(id));

      const token = crypto.randomBytes(18).toString('hex');
      const timestamp = stamp();
      const complaint = {
        id,
        category,
        severity,
        landmark,
        description,
        ...(coordinates || {}),
        ...(accuracy !== undefined ? { accuracy } : {}),
        ...(coordinates ? { pinSource } : {}),
        language,
        inputMode,
        provider,
        hasPhoto: Boolean(photoBuffer),
        contactName,
        contactPhone,
        ...(citizen ? { userId: citizen.id } : {}),
        department: departmentFor(category),
        status: 'Pending',
        adminNote: '',
        supporters: 0,
        confirmedFixed: 0,
        disputes: 0,
        reopenCount: 0,
        tokenHash: crypto.createHash('sha256').update(token).digest('hex'),
        municipal: municipal.initialState(),
        history: [{ at: timestamp, status: 'Pending', note: 'Complaint received.', by: 'citizen' }],
        createdAt: timestamp,
        updatedAt: timestamp,
      };

      if (photoBuffer) store.savePhoto(id, photoBuffer);
      store.insert(complaint);
      if (coordinates) recordSignal({ category, ...coordinates, deviceId: body.deviceId, kind: 'complaint', net: netOf(req) });
      municipal.dispatch(id);
      res.status(201).json({
        id,
        token,
        complaint: publicComplaint(complaint, now()),
        municipalConnected: municipal.enabled,
      });
    } catch (error) {
      if (!(error instanceof InputError)) throw error;
      res.status(400).json({ error: error.message });
    }
  });

  // ---- Citizen accounts ----------------------------------------------------------------

  const wrapAccount = (handler) => async (req, res) => {
    try { await handler(req, res); } catch (error) {
      if (!(error instanceof AccountError)) throw error;
      res.status(error.status).json({ error: error.message });
    }
  };
  const needCitizen = (req, res) => {
    const user = accounts.fromRequest(req);
    if (!user) { res.status(401).json({ error: 'Please sign in.' }); return null; }
    return user;
  };

  router.post('/api/auth/signup', limitMiddleware(authLimiter, 'Too many attempts. Please wait a few minutes.'), wrapAccount(async (req, res) => {
    res.status(201).json(await accounts.signup(req.body || {}));
  }));
  router.post('/api/auth/login', limitMiddleware(authLimiter, 'Too many attempts. Please wait a few minutes.'), wrapAccount(async (req, res) => {
    res.json(await accounts.login(req.body || {}));
  }));
  router.get('/api/me', (req, res) => {
    const user = needCitizen(req, res);
    if (user) res.json({ user: accounts.view(user) });
  });
  router.patch('/api/me', wrapAccount(async (req, res) => {
    const user = needCitizen(req, res);
    if (user) res.json({ user: accounts.update(user, req.body || {}) });
  }));
  router.get('/api/me/complaints', (req, res) => {
    const user = needCitizen(req, res);
    if (!user) return;
    const mine = store.getAll().filter((complaint) => complaint.userId === user.id)
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    res.json({
      submitted: mine.length,
      resolved: mine.filter((complaint) => !domain.isOpen(complaint)).length,
      complaints: mine.slice(0, 50).map((complaint) => domain.publicComplaint(complaint, now())),
    });
  });
  // Complaints filed from this phone before signing in carry a secret token that only the phone holds.
  // Presenting it proves the phone filed the complaint, so it is attached to the account that is now signed in.
  router.post('/api/me/claim', (req, res) => {
    const user = needCitizen(req, res);
    if (!user) return;
    const items = Array.isArray(req.body && req.body.items) ? req.body.items.slice(0, 50) : [];
    let claimed = 0;
    for (const item of items) {
      const complaint = item && typeof item.id === 'string' ? store.getById(item.id.toUpperCase()) : null;
      if (!complaint || complaint.userId || !tokenMatches(complaint, item.token)) continue;
      store.update(complaint.id, (draft) => { draft.userId = user.id; });
      claimed += 1;
    }
    res.json({ claimed });
  });
  // Deleting an account removes the profile and unlinks the person from their complaints. The complaints stay
  // on the civic record (other people support them and crews act on them) but no longer carry a name or number.
  router.delete('/api/me', wrapAccount(async (req, res) => {
    const user = needCitizen(req, res);
    if (!user) return;
    await accounts.remove(user, (req.body || {}).password);
    store.getAll().filter((complaint) => complaint.userId === user.id).forEach((complaint) => {
      store.update(complaint.id, (draft) => { delete draft.userId; draft.contactName = ''; draft.contactPhone = ''; });
    });
    res.json({ ok: true });
  }));

  router.get('/api/complaints/:ref', limitMiddleware(lookupLimiter, 'Too many lookups. Please wait a few minutes.'), (req, res) => {
    const ref = lookupRef(req.params.ref);
    const complaint = ref && store.find(ref);
    if (!complaint) return res.status(404).json({ error: 'Complaint not found. Check the number and try again.' });
    res.json(publicComplaint(complaint, now()));
  });

  // "Me too": another citizen backs an existing open report instead of filing a duplicate.
  router.post('/api/complaints/:ref/support', limitMiddleware(actionLimiter, 'Too many requests.'), (req, res) => {
    const ref = lookupRef(req.params.ref);
    const existing = ref && store.find(ref);
    if (!existing) return res.status(404).json({ error: 'Complaint not found.' });
    if (!domain.isOpen(existing)) return res.status(409).json({ error: 'This complaint is already closed.' });
    if (!recordVote(req, existing.id, 'support')) {
      return res.json({ ...publicComplaint(existing, now()), alreadyCounted: true });
    }
    if (typeof existing.lat === 'number') recordSignal({ category: existing.category, lat: existing.lat, lng: existing.lng, deviceId: req.body?.deviceId, kind: 'support', net: netOf(req) });
    const updated = store.update(existing.id, (draft) => {
      draft.supporters = (draft.supporters || 0) + 1;
      draft.updatedAt = stamp();
    });
    res.json(publicComplaint(updated, now()));
  });

  // The anti-"closed but not fixed" check: citizens confirm or dispute a Resolved status.
  router.post('/api/complaints/:ref/verify', limitMiddleware(actionLimiter, 'Too many requests.'), (req, res) => {
    const ref = lookupRef(req.params.ref);
    const existing = ref && store.find(ref);
    if (!existing) return res.status(404).json({ error: 'Complaint not found.' });
    if (existing.status !== 'Resolved') {
      return res.status(409).json({ error: 'Only resolved complaints can be verified.' });
    }
    if (typeof req.body?.fixed !== 'boolean') return res.status(400).json({ error: 'Say whether the road was fixed.' });

    const isReporter = tokenMatches(existing, req.body.token);
    if (!recordVote(req, existing.id, req.body.fixed ? 'fixed' : 'notfixed') && !isReporter) {
      return res.json({ ...publicComplaint(existing, now()), alreadyCounted: true });
    }

    const updated = store.update(existing.id, (draft) => {
      const timestamp = stamp();
      draft.updatedAt = timestamp;
      if (req.body.fixed) {
        draft.confirmedFixed = (draft.confirmedFixed || 0) + 1;
        return;
      }
      draft.disputes = (draft.disputes || 0) + 1;
      // The reporter's word reopens at once; strangers need three independent reports.
      if (isReporter || draft.disputes >= 3) {
        draft.status = 'Reopened';
        draft.reopenCount = (draft.reopenCount || 0) + 1;
        draft.reopenedAt = timestamp;
        draft.resolvedAt = null;
        draft.history.push({
          at: timestamp,
          status: 'Reopened',
          note: isReporter ? 'The person who reported it says the road is not fixed.' : 'Several citizens say the road is not fixed.',
          by: 'citizen',
        });
      }
    });
    res.json(publicComplaint(updated, now()));
  });

  // A bare flag: "I can see a problem here", without filing a full complaint.
  router.post('/api/signals', limitMiddleware(signalLimiter, 'Too many flags from this network.'), (req, res) => {
    try {
      const { category, deviceId } = req.body || {};
      if (!CATEGORIES.includes(category) || category === 'Other') throw new InputError('Invalid category.');
      if (!validDeviceId(deviceId)) throw new InputError('Invalid device id.');
      const coordinates = coordinatePair(req.body.lat, req.body.lng);
      if (!coordinates) throw new InputError('Location is required.');
      const people = recordSignal({ category, ...coordinates, deviceId, kind: 'flag', net: netOf(req) });
      res.status(201).json({ ok: true, people });
    } catch (error) {
      if (!(error instanceof InputError)) throw error;
      res.status(400).json({ error: error.message });
    }
  });

  router.get('/api/stats/public', (req, res) => {
    res.json(domain.publicStats(store.getAll(), now()));
  });

  // ---- Municipal system callback --------------------------------------------------

  router.post('/api/municipal/callback', limitMiddleware(callbackLimiter, 'Too many requests.'), (req, res) => {
    if (!municipal.verifySignature(req.rawBody, req.get('x-sadaksaathi-signature'))) {
      return res.status(401).json({ error: 'Invalid signature.' });
    }
    const status = mapMunicipalStatus(req.body?.status);
    const ref = lookupRef(req.body?.complaintId);
    const existing = ref && store.find(ref);
    if (!existing) return res.status(404).json({ error: 'Complaint not found.' });
    if (!status) return res.status(400).json({ error: 'Unknown status.' });

    const note = stringField(req.body.note || '', 'Note', { max: 500 });
    const updated = store.update(existing.id, (draft) => {
      const timestamp = stamp();
      applyStatus(draft, status, note, 'municipal', timestamp);
      if (typeof req.body.reference === 'string') {
        draft.municipal = { ...draft.municipal, sync: 'synced', reference: req.body.reference.slice(0, 80) };
      }
    });
    res.json({ ok: true, status: updated.status });
  });

  function applyStatus(draft, status, note, by, timestamp) {
    const changed = draft.status !== status;
    draft.status = status;
    if (note) draft.adminNote = note;
    draft.updatedAt = timestamp;
    if (status === 'Resolved') {
      draft.resolvedAt = timestamp;
      // A new resolution starts a fresh round of citizen verification.
      if (changed) {
        draft.disputes = 0;
      }
    } else if (changed) {
      draft.resolvedAt = null;
    }
    if (changed || note) draft.history.push({ at: timestamp, status, note, by });
  }

  // ---- Admin ----------------------------------------------------------------------

  router.post('/api/admin/login', (req, res) => {
    const limit = loginLimiter.hit(clientKey(req));
    if (!limit.allowed) {
      res.set('Retry-After', String(limit.retryAfter));
      return res.status(429).json({ error: 'Too many login attempts. Try again in a few minutes.' });
    }
    if (!auth.checkPassword(req.body?.password)) {
      return res.status(401).json({ error: 'Admin password is incorrect.' });
    }
    loginLimiter.reset(clientKey(req));
    res.json({ ...auth.issueToken(), defaultPassword });
  });

  router.get('/api/admin/complaints', requireAdmin, (req, res) => {
    const nowMs = now();
    const query = String(req.query.q || '').trim().toLowerCase();
    let list = store.getAll().map((complaint) => adminComplaint(complaint, nowMs));

    if (req.query.status === 'open') list = list.filter((complaint) => domain.isOpen(complaint));
    else if (STATUSES.includes(req.query.status)) list = list.filter((complaint) => complaint.status === req.query.status);
    if (CATEGORIES.includes(req.query.category)) list = list.filter((complaint) => complaint.category === req.query.category);
    if (SEVERITIES.includes(req.query.severity)) list = list.filter((complaint) => complaint.severity === req.query.severity);
    if (req.query.overdue === '1') list = list.filter((complaint) => complaint.overdue);
    if (query) {
      list = list.filter((complaint) =>
        [complaint.id, complaint.landmark, complaint.description, complaint.category].some((field) => String(field || '').toLowerCase().includes(query)),
      );
    }

    const sorters = {
      priority: (a, b) => b.priority - a.priority,
      oldest: (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt),
      newest: (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt),
    };
    list.sort(sorters[req.query.sort] || sorters.newest);
    const limit = Math.min(Math.max(Number(req.query.limit) || 200, 1), 500);
    res.json({ complaints: list.slice(0, limit), total: list.length });
  });

  router.patch('/api/admin/complaints/:id', requireAdmin, (req, res) => {
    const { status, adminNote, department } = req.body || {};
    if (status === undefined && adminNote === undefined && department === undefined) {
      return res.status(400).json({ error: 'Provide a status, admin note or department.' });
    }

    try {
      const existing = store.getById(String(req.params.id).toUpperCase());
      if (!existing) return res.status(404).json({ error: 'Complaint not found.' });

      const nextStatus = status === undefined ? undefined : stringField(status, 'Status', { required: true });
      if (nextStatus !== undefined && !STATUSES.includes(nextStatus)) throw new InputError('Invalid status.');
      const note = adminNote === undefined ? undefined : stringField(adminNote, 'Admin note', { max: 500 });
      const nextDepartment = department === undefined ? undefined : stringField(department, 'Department', { required: true, max: 80 });
      const effectiveNote = note === undefined ? existing.adminNote : note;
      // Citizens see this note: a rejection with no reason is how complaints get ignored.
      if (nextStatus === 'Rejected' && existing.status !== 'Rejected' && !effectiveNote) {
        throw new InputError('Add a note explaining why the complaint is rejected.');
      }

      const updated = store.update(existing.id, (draft) => {
        const timestamp = stamp();
        if (nextDepartment !== undefined) draft.department = nextDepartment;
        if (nextStatus !== undefined) {
          applyStatus(draft, nextStatus, note === undefined ? '' : note, 'admin', timestamp);
          if (note !== undefined) draft.adminNote = note;
        } else if (note !== undefined) {
          draft.adminNote = note;
          draft.updatedAt = timestamp;
          if (note) draft.history.push({ at: timestamp, status: draft.status, note, by: 'admin' });
        } else {
          draft.updatedAt = timestamp;
        }
      });
      res.json({ complaint: adminComplaint(updated, now()) });
    } catch (error) {
      if (!(error instanceof InputError)) throw error;
      res.status(400).json({ error: error.message });
    }
  });

  router.get('/api/admin/complaints/:id/photo', requireAdmin, (req, res) => {
    const id = String(req.params.id).toUpperCase();
    if (!/^SS-\d{4}-\d{6}$/.test(id)) return res.status(404).json({ error: 'Photo not found.' });
    const photo = store.readPhoto(id);
    if (!photo) return res.status(404).json({ error: 'Photo not found.' });
    res.set('Content-Type', 'image/jpeg');
    res.set('Cache-Control', 'private, max-age=3600');
    res.send(photo);
  });

  router.post('/api/admin/complaints/:id/resync', requireAdmin, async (req, res) => {
    const id = String(req.params.id).toUpperCase();
    if (!store.getById(id)) return res.status(404).json({ error: 'Complaint not found.' });
    if (!municipal.enabled) return res.status(409).json({ error: 'No municipal webhook is configured.' });
    const updated = await municipal.resend(id);
    res.json({ complaint: adminComplaint(updated, now()) });
  });

  router.get('/api/admin/hotspots', requireAdmin, (req, res) => {
    res.json({ threshold: crowdThreshold, hotspots: domain.hotspots(store.getSignals(), store.getAll(), now(), crowdThreshold) });
  });

  router.get('/api/admin/metrics', requireAdmin, (req, res) => {
    const nowMs = now();
    const complaints = store.getAll();
    const syncCounts = domain.countBy(complaints, (complaint) => complaint.municipal?.sync || 'not_configured');
    res.json({
      repair: domain.repairStats(complaints, nowMs),
      funnel: domain.funnelStats(store.getEvents()),
      byCategory: domain.countBy(complaints, (complaint) => complaint.category),
      bySeverity: domain.countBy(complaints, (complaint) => complaint.severity),
      byLanguage: domain.countBy(complaints, (complaint) => complaint.language),
      byStatus: domain.countBy(complaints, (complaint) => complaint.status),
      byDepartment: domain.countBy(
        complaints.filter(domain.isOpen),
        (complaint) => complaint.department || departmentFor(complaint.category),
      ),
      municipal: { enabled: municipal.enabled, ...syncCounts },
      crowdEscalated: complaints.filter((complaint) => complaint.crowdEscalated).length,
      hotspots: domain.hotspots(store.getSignals(), complaints, nowMs, crowdThreshold).length,
      slaDays: domain.SLA_DAYS,
      defaultPassword,
    });
  });

  router.get('/api/admin/export.csv', requireAdmin, (req, res) => {
    const nowMs = now();
    const columns = [
      'id', 'createdAt', 'status', 'category', 'severity', 'department', 'landmark', 'lat', 'lng', 'mapUrl',
      'supporters', 'ageDays', 'dueBy', 'overdue', 'description', 'adminNote', 'contactName', 'contactPhone', 'municipalRef',
    ];
    const rows = store.getAll().map((complaint) => {
      const view = adminComplaint(complaint, nowMs);
      return { ...view, municipalRef: complaint.municipal?.reference || '' };
    });
    const csv = [columns.join(',')]
      .concat(rows.map((row) => columns.map((column) => csvCell(row[column])).join(',')))
      .join('\n');
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', 'attachment; filename="sadak-saathi-complaints.csv"');
    res.send(`﻿${csv}\n`);
  });

  const dispatcher = createDispatcher({ url: alertWebhookUrl, secret: alertWebhookSecret, fetchImpl: alertFetch, sleep: alertSleep, now });
  /** A pothole the phones found by themselves. Nobody owns it: the token is thrown away. */
  function fileSensedPothole({ lat, lng, people }) {
    let id;
    do {
      id = `SS-${new Date(now()).getFullYear()}-${crypto.randomInt(0, 1000000).toString().padStart(6, '0')}`;
    } while (store.getById(id));
    const timestamp = stamp();
    const complaint = {
      id,
      category: 'Pothole',
      severity: 'Normal',
      landmark: '',
      description: `Pothole detected automatically: ${people} ${people === 1 ? 'phone' : 'phones'} felt the same dip and rebound driving over this spot.`,
      lat: Number(lat.toFixed(6)),
      lng: Number(lng.toFixed(6)),
      pinSource: 'gps',
      language: 'en-IN',
      inputMode: 'text',
      provider: 'text',
      source: 'sensor',
      reports: people,
      hasPhoto: false,
      contactName: '',
      contactPhone: '',
      department: departmentFor('Pothole'),
      status: 'Pending',
      adminNote: '',
      supporters: 0,
      confirmedFixed: 0,
      disputes: 0,
      reopenCount: 0,
      tokenHash: crypto.createHash('sha256').update(crypto.randomBytes(18)).digest('hex'),
      municipal: municipal.initialState(),
      history: [{ at: timestamp, status: 'Pending', note: 'Detected automatically by phone motion sensors.', by: 'sensor' }],
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    store.insert(complaint);
    municipal.dispatch(id);
    return id;
  }

  mountSafety(router, { store, dispatcher, now, publicBaseUrl, requireAdmin, InputError, coordinatePair, validDeviceId, netOf, roadCheck, potholeMinPhones, fileSensedPothole });
  router.municipal = municipal;
  router.dispatcher = dispatcher;
  return router;
}

module.exports = {
  createRouter,
  haversineMeters,
  publicComplaint,
};
