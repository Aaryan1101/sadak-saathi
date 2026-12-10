'use strict';

/** Sliding-window limiter. Keys are pruned as they age out, so memory stays bounded. */
function createLimiter({ limit, windowMs, now = Date.now }) {
  const buckets = new Map();
  let lastSweep = now();

  function sweep(currentTime) {
    if (currentTime - lastSweep < windowMs) return;
    lastSweep = currentTime;
    for (const [key, stamps] of buckets) {
      const recent = stamps.filter((stamp) => currentTime - stamp < windowMs);
      if (recent.length) buckets.set(key, recent);
      else buckets.delete(key);
    }
  }

  return {
    /** Returns { allowed, retryAfter } and records the hit when allowed. */
    hit(key) {
      const currentTime = now();
      sweep(currentTime);
      const recent = (buckets.get(key) || []).filter((stamp) => currentTime - stamp < windowMs);
      if (recent.length >= limit) {
        buckets.set(key, recent);
        return { allowed: false, retryAfter: Math.max(1, Math.ceil((windowMs - (currentTime - recent[0])) / 1000)) };
      }
      recent.push(currentTime);
      buckets.set(key, recent);
      return { allowed: true, retryAfter: 0 };
    },
    reset(key) {
      buckets.delete(key);
    },
  };
}

function clientKey(req) {
  return req.ip || req.socket.remoteAddress || 'unknown';
}

/** Express middleware factory. */
function limitMiddleware(limiter, message) {
  return (req, res, next) => {
    const result = limiter.hit(clientKey(req));
    if (!result.allowed) {
      res.set('Retry-After', String(result.retryAfter));
      return res.status(429).json({ error: message });
    }
    next();
  };
}

module.exports = { createLimiter, limitMiddleware, clientKey };
