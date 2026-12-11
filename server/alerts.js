'use strict';

const crypto = require('node:crypto');

const RETRY_DELAYS_MS = [0, 3000, 15000, 60000];

const clean = (value, max = 40) => String(value || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, max);

/** The SMS text for contacts, in Hindi and English together so any phone shows something readable. */
function messageFor(alert, event, trackUrl) {
  const who = clean(alert.name) || '';
  const hi = who || 'आपके परिचित';
  const en = who || 'Someone you know';
  if (event === 'alert.safe') {
    return `सड़क साथी: ${hi} ने बताया कि वे सुरक्षित हैं। | Sadak Saathi: ${en} says they are safe.`;
  }
  if (alert.kind === 'crash') {
    return `सड़क साथी आपातकाल: ${hi} की गाड़ी का एक्सीडेंट हुआ हो सकता है। लाइव लोकेशन: ${trackUrl} | Sadak Saathi emergency: ${en} may have been in a road accident. Live location: ${trackUrl}`;
  }
  return `सड़क साथी आपातकाल: ${hi} ने मदद माँगी है। लाइव लोकेशन: ${trackUrl} | Sadak Saathi emergency: ${en} has asked for help. Live location: ${trackUrl}`;
}

/**
 * Hands alerts to whatever actually sends SMS or calls. Sending a text needs a paid gateway, which
 * this repository cannot own, so the dispatcher is a signed webhook (ALERT_WEBHOOK_URL) that a small
 * relay turns into SMS/WhatsApp. With none configured nothing is sent and the app is told so, which
 * lets the phone fall back to its own SMS composer instead of pretending an alert went out.
 */
function createDispatcher({ url = '', secret = '', fetchImpl = globalThis.fetch, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), now = Date.now } = {}) {
  const enabled = Boolean(url);
  const pending = new Set();

  function sign(body) {
    return `sha256=${crypto.createHmac('sha256', secret).update(body).digest('hex')}`;
  }

  async function deliverOnce(payload) {
    const body = JSON.stringify(payload);
    const headers = { 'Content-Type': 'application/json' };
    if (secret) headers['X-SadakSaathi-Signature'] = sign(body);
    const response = await fetchImpl(url, { method: 'POST', headers, body, signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error(`webhook answered ${response.status}`);
  }

  /** Returns {state, attempts, at, error?}. Never throws. */
  async function deliver(alert, event, trackUrl) {
    if (!enabled) return { state: 'not_configured', attempts: 0, at: new Date(now()).toISOString() };
    const payload = {
      event,
      alertId: alert.id,
      kind: alert.kind,
      message: messageFor(alert, event, trackUrl),
      trackUrl,
      contacts: alert.contacts.map((contact) => ({ name: contact.name, phone: contact.phone })),
      location: typeof alert.lat === 'number' ? { lat: alert.lat, lng: alert.lng, accuracyMeters: alert.accuracy || null } : null,
      language: alert.language || 'hi-IN',
      createdAt: alert.createdAt,
    };
    let lastError = '';
    for (let attempt = 0; attempt < RETRY_DELAYS_MS.length; attempt += 1) {
      if (RETRY_DELAYS_MS[attempt]) await sleep(RETRY_DELAYS_MS[attempt]);
      try {
        await deliverOnce(payload);
        return { state: 'sent', attempts: attempt + 1, at: new Date(now()).toISOString() };
      } catch (error) {
        lastError = String(error.message || error).slice(0, 120);
      }
    }
    return { state: 'failed', attempts: RETRY_DELAYS_MS.length, at: new Date(now()).toISOString(), error: lastError };
  }

  /** Fire and track: lets tests (and shutdown) wait for outstanding deliveries. */
  function track(promise) {
    pending.add(promise);
    promise.finally(() => pending.delete(promise));
    return promise;
  }

  return { enabled, deliver, track, whenIdle: () => Promise.all([...pending]), messageFor };
}

module.exports = { createDispatcher, messageFor };
