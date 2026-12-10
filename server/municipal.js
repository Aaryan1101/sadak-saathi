'use strict';

const crypto = require('node:crypto');
const { departmentFor, mapUrl } = require('./domain');

const MAX_ATTEMPTS = 8;
const STATUS_MAP = {
  pending: 'Pending',
  registered: 'Pending',
  received: 'Pending',
  open: 'Pending',
  'in review': 'In review',
  in_review: 'In review',
  review: 'In review',
  assigned: 'In progress',
  'in progress': 'In progress',
  in_progress: 'In progress',
  'work started': 'In progress',
  resolved: 'Resolved',
  closed: 'Resolved',
  fixed: 'Resolved',
  rejected: 'Rejected',
  invalid: 'Rejected',
};

function mapMunicipalStatus(value) {
  return STATUS_MAP[String(value || '').trim().toLowerCase()] || null;
}

function sign(secret, body) {
  return `sha256=${crypto.createHmac('sha256', secret).update(body).digest('hex')}`;
}

/**
 * Hand-off to the city's grievance system.
 *
 * Municipal portals differ per city and most expose no public API, so this is a
 * webhook adapter: every new complaint is POSTed (HMAC-signed) to
 * MUNICIPAL_WEBHOOK_URL with retries and backoff, and the city can call
 * POST /api/municipal/callback to push status changes and its own reference
 * number back. With no URL configured the complaint is clearly marked as held
 * in the Sadak Saathi desk only: the app never pretends it reached a city system.
 */
function createMunicipal({ store, url = '', secret = '', fetchImpl = globalThis.fetch, now = Date.now, publicBaseUrl = '' }) {
  const enabled = Boolean(url);

  function payloadFor(complaint) {
    return {
      event: 'complaint.created',
      complaintId: complaint.id,
      category: complaint.category,
      severity: complaint.severity,
      department: complaint.department || departmentFor(complaint.category),
      description: complaint.description,
      landmark: complaint.landmark,
      location: typeof complaint.lat === 'number' ? { lat: complaint.lat, lng: complaint.lng, accuracyMeters: complaint.accuracy || null, mapUrl: mapUrl(complaint) } : null,
      supporters: complaint.supporters || 0,
      hasPhoto: Boolean(complaint.hasPhoto),
      language: complaint.language,
      reportedAt: complaint.createdAt,
      statusUrl: publicBaseUrl ? `${publicBaseUrl}/status?id=${complaint.id}` : undefined,
    };
  }

  function recordAttempt(id, patch) {
    return store.update(id, (draft) => {
      draft.municipal = { ...draft.municipal, ...patch };
    });
  }

  async function send(id) {
    const complaint = store.getById(id);
    if (!complaint || !enabled) return null;
    const attempts = (complaint.municipal?.attempts || 0) + 1;
    const body = JSON.stringify(payloadFor(complaint));
    const headers = { 'Content-Type': 'application/json', 'X-SadakSaathi-Event': 'complaint.created' };
    if (secret) headers['X-SadakSaathi-Signature'] = sign(secret, body);

    try {
      const response = await fetchImpl(url, { method: 'POST', headers, body, signal: AbortSignal.timeout(10000) });
      if (!response.ok) throw new Error(`Municipal system answered HTTP ${response.status}`);
      const result = await response.json().catch(() => ({}));
      const reference = typeof result.reference === 'string' ? result.reference.slice(0, 80) : '';
      return recordAttempt(id, { sync: 'synced', attempts, syncedAt: new Date(now()).toISOString(), reference, lastError: '' });
    } catch (error) {
      const failed = attempts >= MAX_ATTEMPTS;
      const backoffMinutes = Math.min(2 ** attempts, 60);
      return recordAttempt(id, {
        sync: failed ? 'failed' : 'pending',
        attempts,
        lastError: String(error.message || error).slice(0, 200),
        nextAttemptAt: new Date(now() + backoffMinutes * 60000).toISOString(),
      });
    }
  }

  return {
    enabled,

    initialState() {
      return enabled
        ? { sync: 'pending', attempts: 0, reference: '' }
        : { sync: 'not_configured', attempts: 0, reference: '' };
    },

    /** Fire-and-forget: filing a complaint must never wait on the city's server. */
    dispatch(id) {
      if (enabled) send(id).catch(() => {});
    },

    resend(id) {
      store.update(id, (draft) => {
        draft.municipal = { ...draft.municipal, sync: 'pending', attempts: 0, lastError: '' };
      });
      return send(id);
    },

    async retryDue() {
      if (!enabled) return 0;
      const due = store.getAll().filter(
        (complaint) =>
          complaint.municipal?.sync === 'pending' &&
          complaint.municipal.attempts > 0 &&
          Date.parse(complaint.municipal.nextAttemptAt || 0) <= now(),
      );
      for (const complaint of due) await send(complaint.id);
      // Anything that never got a first attempt (server restarted mid-flight).
      const fresh = store.getAll().filter((c) => c.municipal?.sync === 'pending' && !c.municipal.attempts);
      for (const complaint of fresh) await send(complaint.id);
      return due.length + fresh.length;
    },

    verifySignature(rawBody, signature) {
      if (!secret || typeof signature !== 'string' || !rawBody) return false;
      const expected = Buffer.from(sign(secret, rawBody));
      const provided = Buffer.from(signature);
      return expected.length === provided.length && crypto.timingSafeEqual(expected, provided);
    },
  };
}

module.exports = { createMunicipal, mapMunicipalStatus, sign };
