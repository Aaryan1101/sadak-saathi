'use strict';

const crypto = require('node:crypto');

const TOKEN_TTL_MS = 8 * 60 * 60 * 1000;

function safeEqual(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') return false;
  const a = crypto.createHash('sha256').update(provided).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

/**
 * Short-lived signed admin tokens, so the password itself is not kept in the
 * browser after login. Tokens are HMACs; restarting the server (or changing
 * SESSION_SECRET) signs everyone out.
 */
function createAuth({ password, secret = crypto.randomBytes(32).toString('hex'), now = Date.now }) {
  function sign(payload) {
    return crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  }

  return {
    checkPassword(candidate) {
      return safeEqual(candidate, password);
    },

    issueToken() {
      const expires = now() + TOKEN_TTL_MS;
      const payload = Buffer.from(JSON.stringify({ exp: expires, n: crypto.randomBytes(6).toString('hex') })).toString('base64url');
      return { token: `${payload}.${sign(payload)}`, expiresAt: new Date(expires).toISOString() };
    },

    verifyToken(token) {
      if (typeof token !== 'string' || !token.includes('.')) return false;
      const [payload, signature] = token.split('.');
      if (!safeEqual(signature, sign(payload))) return false;
      try {
        return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')).exp > now();
      } catch (error) {
        return false;
      }
    },

    /** Bearer token from login, or the raw password header for scripts and curl. */
    authorize(req) {
      const header = req.get('authorization') || '';
      if (header.startsWith('Bearer ')) return this.verifyToken(header.slice(7));
      return this.checkPassword(req.get('x-admin-password'));
    },
  };
}

module.exports = { createAuth, safeEqual };
