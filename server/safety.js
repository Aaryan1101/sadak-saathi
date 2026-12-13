'use strict';

const crypto = require('node:crypto');
const domain = require('./domain');
const { createLimiter, limitMiddleware, clientKey } = require('./limits');

const HOUR = 60 * 60 * 1000;
const TRAIL_MAX = 60;
const VIEW_TTL_MS = 48 * HOUR;
const PHONE_KEEP_MS = 7 * 24 * HOUR;
const KINDS = ['sos', 'crash', 'test'];

const sha = (value) => crypto.createHash('sha256').update(String(value)).digest('hex');
const token = () => crypto.randomBytes(18).toString('base64url');
const sameHash = (hash, candidate) => {
  if (typeof candidate !== 'string' || !candidate || !hash) return false;
  const a = Buffer.from(sha(candidate), 'hex');
  const b = Buffer.from(hash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

/** "98765 43210", "+91-98765-43210", "09876543210" -> "+919876543210". */
function normalizePhone(raw) {
  let digits = String(raw || '').replace(/[\s\-().]/g, '');
  if (/^0\d{10}$/.test(digits)) digits = digits.slice(1);
  if (/^[6-9]\d{9}$/.test(digits)) digits = `+91${digits}`;
  else if (/^91[6-9]\d{9}$/.test(digits)) digits = `+${digits}`;
  return /^\+\d{10,14}$/.test(digits) ? digits : null;
}

const maskPhone = (phone) => (phone ? `${'•'.repeat(Math.max(0, phone.length - 3))}${phone.slice(-3)}` : '');

/**
 * Safety alerts (SOS / crash) and road sensing.
 *
 * Privacy: contacts' numbers are kept only so the alert can be handed to the sender, and are wiped
 * (kept masked) once the person says they are safe or after seven days. The page contacts open
 * shows position and status only, never anyone's phone number.
 */
function mountSafety(router, { store, dispatcher, now, publicBaseUrl, requireAdmin, InputError, coordinatePair, validDeviceId, netOf, roadCheck, potholeMinPhones = 3, fileSensedPothole }) {
  const alertLimiter = createLimiter({ limit: 10, windowMs: HOUR, now });
  const deviceAlertLimiter = createLimiter({ limit: 6, windowMs: HOUR, now });
  const trailLimiter = createLimiter({ limit: 900, windowMs: HOUR, now });
  const roadLimiter = createLimiter({ limit: 600, windowMs: HOUR, now });
  const hazardLimiter = createLimiter({ limit: 120, windowMs: 10 * 60 * 1000, now });
  const viewLimiter = createLimiter({ limit: 600, windowMs: 10 * 60 * 1000, now });

  const baseUrl = (req) => (publicBaseUrl || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
  const iso = () => new Date(now()).toISOString();

  function readContacts(raw) {
    if (!Array.isArray(raw) || raw.length < 1 || raw.length > 5) throw new InputError('Add one to five emergency contacts.');
    const seen = new Set();
    return raw.map((entry) => {
      const phone = normalizePhone(entry && entry.phone);
      if (!phone) throw new InputError('A contact phone number is not valid.');
      if (seen.has(phone)) throw new InputError('A contact is listed twice.');
      seen.add(phone);
      return { name: String((entry && entry.name) || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 40), phone };
    });
  }

  function purgeOldPhones() {
    const cutoff = now() - PHONE_KEEP_MS;
    store.getAlerts().forEach((alert) => {
      if (Date.parse(alert.createdAt) < cutoff && alert.contacts.some((c) => !c.masked)) {
        store.updateAlert(alert.id, (draft) => { draft.contacts = draft.contacts.map((c) => ({ name: c.name, phone: maskPhone(c.phone), masked: true })); });
      }
    });
  }

  function speedOf(value) {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value < 400 ? Math.round(value) : null;
  }

  const publicAlert = (alert) => ({
    status: alert.status,
    kind: alert.kind,
    outcome: alert.outcome || null,
    name: alert.name || '',
    lat: alert.lat ?? null,
    lng: alert.lng ?? null,
    accuracy: alert.accuracy ?? null,
    speedKmh: alert.speedKmh ?? null,
    createdAt: alert.createdAt,
    updatedAt: alert.updatedAt,
    trail: (alert.trail || []).slice(-20),
  });

  // ---- create ---------------------------------------------------------------------------------

  router.post('/api/safety/alerts', limitMiddleware(alertLimiter, 'Too many alerts from this network.'), (req, res) => {
    try {
      const body = req.body || {};
      if (!KINDS.includes(body.kind)) throw new InputError('Invalid alert kind.');
      if (!validDeviceId(body.deviceId)) throw new InputError('Invalid device id.');
      const where = coordinatePair(body.lat, body.lng);
      if (!where) throw new InputError('Location is required.');
      const contacts = readContacts(body.contacts);
      if (!deviceAlertLimiter.hit(body.deviceId).allowed) return res.status(429).json({ error: 'Too many alerts from this phone.' });

      purgeOldPhones();
      const ownerToken = token();
      const viewToken = token();
      const timestamp = iso();
      const alert = {
        id: `SOS-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
        kind: body.kind,
        status: 'active',
        name: String(body.name || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 40),
        language: typeof body.language === 'string' ? body.language.slice(0, 10) : 'hi-IN',
        contacts,
        lat: where.lat,
        lng: where.lng,
        accuracy: typeof body.accuracy === 'number' ? Math.round(body.accuracy) : null,
        speedKmh: speedOf(body.speedKmh),
        impactG: typeof body.impactG === 'number' && body.impactG > 0 && body.impactG < 100 ? Number(body.impactG.toFixed(1)) : null,
        ownerHash: sha(ownerToken),
        viewHash: sha(viewToken),
        createdAt: timestamp,
        updatedAt: timestamp,
        trail: [{ lat: where.lat, lng: where.lng, t: timestamp }],
        dispatch: { state: body.kind === 'test' ? 'skipped_test' : 'pending', attempts: 0 },
      };
      store.insertAlert(alert);
      const trackUrl = `${baseUrl(req)}/track/${viewToken}`;

      if (alert.kind !== 'test') {
        dispatcher.track(dispatcher.deliver(alert, 'alert.created', trackUrl).then((result) => {
          store.updateAlert(alert.id, (draft) => { draft.dispatch = result; });
        }));
      }
      res.status(201).json({
        id: alert.id,
        ownerToken,
        viewToken,
        trackUrl,
        // "not_configured" tells the phone to offer its own SMS composer instead.
        dispatch: alert.kind === 'test' ? 'skipped_test' : dispatcher.enabled ? 'queued' : 'not_configured',
      });
    } catch (error) {
      if (!(error instanceof InputError)) throw error;
      res.status(400).json({ error: error.message });
    }
  });

  function ownedAlert(req, res) {
    const alert = store.getAlert(String(req.params.id || ''));
    if (!alert || !sameHash(alert.ownerHash, (req.body || {}).ownerToken)) {
      res.status(404).json({ error: 'Alert not found.' });
      return null;
    }
    return alert;
  }

  router.post('/api/safety/alerts/:id/location', limitMiddleware(trailLimiter, 'Too many updates.'), (req, res) => {
    try {
      const alert = ownedAlert(req, res);
      if (!alert) return undefined;
      if (alert.status !== 'active') return res.status(409).json({ error: 'This alert is closed.' });
      const where = coordinatePair((req.body || {}).lat, (req.body || {}).lng);
      if (!where) throw new InputError('Location is required.');
      const timestamp = iso();
      store.updateAlert(alert.id, (draft) => {
        draft.lat = where.lat;
        draft.lng = where.lng;
        draft.accuracy = typeof req.body.accuracy === 'number' ? Math.round(req.body.accuracy) : draft.accuracy;
        draft.speedKmh = speedOf(req.body.speedKmh);
        draft.updatedAt = timestamp;
        draft.trail = [...draft.trail, { lat: where.lat, lng: where.lng, t: timestamp }].slice(-TRAIL_MAX);
      });
      return res.json({ ok: true });
    } catch (error) {
      if (!(error instanceof InputError)) throw error;
      return res.status(400).json({ error: error.message });
    }
  });

  router.post('/api/safety/alerts/:id/resolve', limitMiddleware(trailLimiter, 'Too many updates.'), (req, res) => {
    const alert = ownedAlert(req, res);
    if (!alert) return undefined;
    if (alert.status !== 'active') return res.json({ ok: true, already: true });
    const outcome = (req.body || {}).outcome === 'false_alarm' ? 'false_alarm' : 'safe';
    const updated = store.updateAlert(alert.id, (draft) => {
      draft.status = 'resolved';
      draft.outcome = outcome;
      draft.updatedAt = iso();
      // The numbers have done their job: keep only a masked copy.
      draft.contacts = draft.contacts.map((c) => ({ name: c.name, phone: maskPhone(c.phone), masked: true }));
    });
    if (updated && alert.kind !== 'test' && alert.dispatch && alert.dispatch.state !== 'not_configured') {
      // Tell the same people the person is safe (the pre-wipe copy of the contacts is used once, in memory).
      const trackUrl = `${baseUrl(req)}/track/${String((req.body || {}).viewToken || '')}`;
      dispatcher.track(dispatcher.deliver(alert, 'alert.safe', trackUrl));
    }
    return res.json({ ok: true });
  });

  // ---- what contacts see ------------------------------------------------------------------------

  router.get('/api/safety/track/:viewToken', limitMiddleware(viewLimiter, 'Too many requests.'), (req, res) => {
    const alert = store.findAlert((item) => sameHash(item.viewHash, req.params.viewToken));
    if (!alert) return res.status(404).json({ error: 'This link is not valid.' });
    if (now() - Date.parse(alert.updatedAt) > VIEW_TTL_MS) return res.status(410).json({ error: 'This link has expired.' });
    res.set('Cache-Control', 'no-store');
    return res.json(publicAlert(alert));
  });

  router.get('/api/admin/alerts', requireAdmin, (req, res) => {
    const alerts = store.getAlerts().reverse().slice(0, 200).map((alert) => ({
      id: alert.id,
      kind: alert.kind,
      status: alert.status,
      outcome: alert.outcome || null,
      name: alert.name,
      lat: alert.lat,
      lng: alert.lng,
      createdAt: alert.createdAt,
      updatedAt: alert.updatedAt,
      contacts: alert.contacts.length,
      dispatch: alert.dispatch && alert.dispatch.state,
    }));
    res.json({ alerts, dispatchConfigured: dispatcher.enabled });
  });

  // ---- road sensing -----------------------------------------------------------------------------

  router.post('/api/road-events', limitMiddleware(roadLimiter, 'Too many events.'), (req, res) => {
    try {
      const body = req.body || {};
      if (!validDeviceId(body.deviceId)) throw new InputError('Invalid device id.');
      const where = coordinatePair(body.lat, body.lng);
      if (!where) throw new InputError('Location is required.');
      const speed = speedOf(body.speedKmh);
      // Standing still or walking over a bump says nothing about the road.
      if (speed === null || speed < 12) return res.status(202).json({ ok: true, counted: false });
      const strength = [1, 2, 3].includes(body.strength) ? body.strength : 1;
      const current = now();
      if (body.pothole === true) return handlePothole(req, res, body, where, speed, current);
      const again = store.getSignals().some((signal) => signal.id === body.deviceId && signal.kind === 'sensor'
        && current - signal.t < 10 * 60 * 1000 && domain.distanceMeters(where.lat, where.lng, signal.lat, signal.lng) <= 30);
      if (!again) {
        store.addSignal({ t: current, id: body.deviceId, category: domain.SENSED, kind: 'sensor', lat: Number(where.lat.toFixed(5)), lng: Number(where.lng.toFixed(5)), strength, net: netOf(req) });
      }
      return res.status(201).json({ ok: true, counted: !again });
    } catch (error) {
      if (!(error instanceof InputError)) throw error;
      return res.status(400).json({ error: error.message });
    }
  });

  // A phone felt the dip-then-rebound of a pothole. One phone is a rumour: it only becomes a complaint when several
  // different phones felt it, the point lies on a drivable road, and no mapped speed breaker is beside it.
  // (demo = the person turned on single-phone filing in Experimental settings; it still needs the road check, but
  // if OpenStreetMap cannot be reached a demo report is filed rather than lost.)
  const POTHOLE_RADIUS_M = 25;
  const SPOT_RADIUS_M = 35;
  const num = (value, max) => (typeof value === 'number' && Number.isFinite(value) ? Math.min(Math.max(value, 0), max) : 0);
  const filing = new Set();

  function handlePothole(req, res, body, where, speed, current) {
    if (speed > 80) return res.status(202).json({ ok: true, counted: false });
    const again = store.getSignals().some((signal) => signal.id === body.deviceId && signal.kind === 'pothole'
      && current - signal.t < 10 * 60 * 1000 && domain.distanceMeters(where.lat, where.lng, signal.lat, signal.lng) <= 30);
    if (again) return res.status(200).json({ ok: true, counted: false });
    const demo = body.demo === true;
    store.addSignal({ t: current, id: body.deviceId, category: domain.POTHOLE_SENSED, kind: 'pothole', lat: Number(where.lat.toFixed(5)), lng: Number(where.lng.toFixed(5)),
      dip: num(body.dipG, 5), rebound: num(body.reboundG, 6), demo, net: netOf(req) });
    res.status(201).json({ ok: true, counted: true });
    considerPothole(where, demo, current).catch(() => {});
    return undefined;
  }

  async function considerPothole(where, demo, current) {
    const cutoff = current - 7 * 24 * HOUR;
    const here = store.getSignals().filter((signal) => signal.kind === 'pothole' && signal.t >= cutoff
      && domain.distanceMeters(where.lat, where.lng, signal.lat, signal.lng) <= POTHOLE_RADIUS_M);
    const people = domain.countPeople(here);
    const needed = demo ? 1 : potholeMinPhones;
    if (people < needed) return;
    const covered = store.getAll().some((complaint) => complaint.category === 'Pothole' && typeof complaint.lat === 'number'
      && domain.isOpen(complaint) && domain.distanceMeters(where.lat, where.lng, complaint.lat, complaint.lng) <= SPOT_RADIUS_M);
    if (covered) return;
    const key = `${where.lat.toFixed(4)},${where.lng.toFixed(4)}`;
    if (filing.has(key)) return;
    filing.add(key);
    try {
      const state = await roadCheck.check(where.lat, where.lng);
      if (state === 'offroad' || state === 'calming') return;
      if (state === 'unknown' && !demo) return;      // cannot verify: wait for the next phone rather than guess
      const stillUncovered = !store.getAll().some((complaint) => complaint.category === 'Pothole' && typeof complaint.lat === 'number'
        && domain.isOpen(complaint) && domain.distanceMeters(where.lat, where.lng, complaint.lat, complaint.lng) <= SPOT_RADIUS_M);
      if (stillUncovered) fileSensedPothole({ lat: where.lat, lng: where.lng, people });
    } finally { filing.delete(key); }
  }

  router.get('/api/hazards', limitMiddleware(hazardLimiter, 'Too many requests.'), (req, res) => {
    const lat = Number(req.query.lat);
    const lng = Number(req.query.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
      return res.status(400).json({ error: 'lat and lng are required.' });
    }
    const radius = Math.min(Math.max(Number(req.query.radius) || 400, 50), 1000);
    res.set('Cache-Control', 'no-store');
    return res.json({ hazards: domain.hazardsNear(lat, lng, radius, store.getAll(), store.getSignals(), now()) });
  });

  router.get('/api/admin/road-roughness', requireAdmin, (req, res) => {
    res.json({ spots: domain.sensedSpots(store.getSignals(), now(), 2) });
  });

  return { clientKey, normalizePhone };
}

module.exports = { mountSafety, normalizePhone, maskPhone };
