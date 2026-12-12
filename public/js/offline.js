/* Offline queue: a complaint that cannot be sent (no signal, server down) is kept
 * on the phone and retried when the connection returns. Nothing is silently lost. */
(function () {
  'use strict';

  const QUEUE_KEY = 'sadakSaathi:queue';
  let flushing = false;

  function readQueue() {
    try {
      const parsed = JSON.parse(localStorage.getItem(QUEUE_KEY) || '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch (error) {
      return [];
    }
  }

  function writeQueue(queue) {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(queue));
    window.dispatchEvent(new CustomEvent('sadak:queue-changed', { detail: { count: queue.length } }));
  }

  function enqueueComplaint(payload) {
    const queue = readQueue();
    const item = {
      localId: `local-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      queuedAt: new Date().toISOString(),
      payload,
    };
    queue.push(item);
    writeQueue(queue);
    return item;
  }

  async function sendComplaint(payload) {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 20000);
    try {
      const response = await fetch('/api/complaints', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(window.SadakAccount ? window.SadakAccount.authHeader() : {}) },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        const error = new Error(data.error || 'The complaint could not be submitted.');
        error.status = response.status;
        throw error;
      }
      return data;
    } finally {
      window.clearTimeout(timeout);
    }
  }

  function remember(result, payload) {
    if (window.SadakMine) {
      window.SadakMine.add({
        id: result.id,
        token: result.token,
        category: payload.category,
        status: result.complaint.status,
        createdAt: result.complaint.createdAt,
      });
    }
  }

  /**
   * Send queued complaints in order. A network/server failure stops the run (try again later).
   * A complaint the server rejects as invalid is marked and skipped, never deleted, so one bad
   * item cannot block the rest and no data is lost.
   */
  async function flushQueue() {
    if (flushing || !navigator.onLine) return 0;
    flushing = true;
    let sent = 0;
    try {
      for (const item of readQueue()) {
        if (item.rejected) continue;
        if (!navigator.onLine) break;
        try {
          const result = await sendComplaint(item.payload);
          remember(result, item.payload);
          const remaining = readQueue().filter((entry) => entry.localId !== item.localId);
          writeQueue(remaining);
          sent += 1;
          window.dispatchEvent(new CustomEvent('sadak:queue-sent', {
            detail: { id: result.id, localId: item.localId, remaining: remaining.filter((entry) => !entry.rejected).length },
          }));
        } catch (error) {
          if (typeof error.status === 'number' && error.status < 500 && error.status !== 429) {
            writeQueue(readQueue().map((entry) => (entry.localId === item.localId ? { ...entry, rejected: true, reason: error.message } : entry)));
            continue;
          }
          window.dispatchEvent(new CustomEvent('sadak:queue-error', { detail: { message: error.message } }));
          break;
        }
      }
    } finally {
      flushing = false;
    }
    return sent;
  }

  window.SadakOffline = {
    enqueueComplaint,
    flushQueue,
    sendComplaint,
    remember,
    getQueuedCount: () => readQueue().filter((entry) => !entry.rejected).length,
  };

  window.addEventListener('online', () => { flushQueue(); });
  window.addEventListener('DOMContentLoaded', () => window.setTimeout(flushQueue, 800));
})();
