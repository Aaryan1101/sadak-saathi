(function () {
  'use strict';

  const QUEUE_KEY = 'sadakSaathi:queue';
  const LAST_COMPLAINT_KEY = 'sadakSaathi:lastComplaint';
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
      localId: `OFFLINE-${Date.now()}-${Math.random().toString(36).slice(2, 7).toUpperCase()}`,
      queuedAt: new Date().toISOString(),
      payload,
    };
    queue.push(item);
    writeQueue(queue);
    localStorage.setItem(
      LAST_COMPLAINT_KEY,
      JSON.stringify({ localId: item.localId, queued: true, createdAt: item.queuedAt }),
    );
    return item;
  }

  async function sendComplaint(payload) {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 12000);
    try {
      const response = await fetch('/api/complaints', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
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

  async function flushQueue() {
    if (flushing || !navigator.onLine) return 0;
    flushing = true;
    let sent = 0;

    try {
      const queue = readQueue();
      while (queue.length && navigator.onLine) {
        const item = queue[0];
        try {
          const result = await sendComplaint(item.payload);
          queue.shift();
          writeQueue(queue);
          sent += 1;
          localStorage.setItem(
            LAST_COMPLAINT_KEY,
            JSON.stringify({
              id: result.id,
              queued: false,
              createdAt: result.complaint.createdAt,
              localId: item.localId,
            }),
          );
          document.dispatchEvent(
            new CustomEvent('sadak:queue-sent', {
              detail: { id: result.id, localId: item.localId, remaining: queue.length },
            }),
          );
        } catch (error) {
          // Keep server/network failures for the next online event. Validation errors
          // are kept too, so no complaint data is silently lost.
          document.dispatchEvent(
            new CustomEvent('sadak:queue-error', { detail: { message: error.message } }),
          );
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
    getQueuedCount: () => readQueue().length,
    sendComplaint,
  };

  window.addEventListener('online', () => {
    flushQueue();
  });
  window.addEventListener('DOMContentLoaded', () => {
    window.setTimeout(flushQueue, 500);
  });
})();
