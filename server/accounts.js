'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { promisify } = require('node:util');

const scrypt = promisify(crypto.scrypt);
const TOKEN_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const LANGS = ['English', 'Hindi', 'Hinglish'];
const DEFAULT_SETTINGS = { readback: true, hinglish: true, crashWatch: true, deleteClips: true, lenientCrash: false, potholeDemo: false };

class AccountError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

function cleanText(value, name, { required = false, max = 80 } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) throw new AccountError(`${name} is required.`);
    return '';
  }
  if (typeof value !== 'string') throw new AccountError(`${name} must be text.`);
  const text = value.trim();
  if (required && !text) throw new AccountError(`${name} is required.`);
  if (text.length > max) throw new AccountError(`${name} must be ${max} characters or fewer.`);
  return text;
}

function cleanPhone(value) {
  const digits = String(value || '').replace(/[^\d]/g, '');
  const national = digits.length === 12 && digits.startsWith('91') ? digits.slice(2) : digits;
  if (!/^[6-9]\d{9}$/.test(national)) throw new AccountError('Enter a valid 10-digit Indian mobile number.');
  return national;
}

function cleanEmail(value) {
  const email = cleanText(value, 'Email', { max: 120 }).toLowerCase();
  if (!email) return '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new AccountError('Enter a valid email address, or leave it empty.');
  return email;
}

function cleanPassword(value) {
  if (typeof value !== 'string' || value.length < 8) throw new AccountError('Password must be at least 8 characters.');
  if (value.length > 128) throw new AccountError('Password is too long.');
  return value;
}

/**
 * Citizen accounts: name, mobile, optional email, home area, language, settings and a password.
 * Passwords are stored as scrypt hashes. Sessions are signed tokens with their own key, so a citizen
 * token can never be accepted as an admin token. File-backed like the complaint store.
 */
function createAccounts({ directory, secret = crypto.randomBytes(32).toString('hex'), now = Date.now }) {
  const file = path.join(directory, 'users.json');
  const key = crypto.createHmac('sha256', secret).update('citizen-session').digest();
  let users = [];
  if (fs.existsSync(file)) {
    users = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(users)) throw new Error('Account data must be a JSON array.');
  }

  function save() {
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    try {
      fs.writeFileSync(tmp, `${JSON.stringify(users, null, 2)}\n`, 'utf8');
      fs.renameSync(tmp, file);
    } finally { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); }
  }

  const sign = (payload) => crypto.createHmac('sha256', key).update(payload).digest('base64url');

  function issue(user) {
    const exp = now() + TOKEN_TTL_MS;
    const payload = Buffer.from(JSON.stringify({ u: user.id, exp })).toString('base64url');
    return { token: `${payload}.${sign(payload)}`, expiresAt: new Date(exp).toISOString() };
  }

  function verify(token) {
    if (typeof token !== 'string' || !token.includes('.')) return null;
    const [payload, signature] = token.split('.');
    const expected = sign(payload);
    if (signature.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return null;
    try {
      const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
      if (!(data.exp > now())) return null;
      return users.find((user) => user.id === data.u) || null;
    } catch (error) { return null; }
  }

  async function hash(password, salt) {
    return (await scrypt(password, salt, 64)).toString('hex');
  }

  const view = (user) => ({
    id: user.id, name: user.name, phone: user.phone, email: user.email || '', ward: user.ward || '',
    language: user.language, settings: { ...DEFAULT_SETTINGS, ...(user.settings || {}) }, createdAt: user.createdAt,
  });

  function cleanSettings(input, current) {
    const next = { ...DEFAULT_SETTINGS, ...(current || {}) };
    if (input && typeof input === 'object') {
      for (const name of Object.keys(DEFAULT_SETTINGS)) if (typeof input[name] === 'boolean') next[name] = input[name];
    }
    return next;
  }

  return {
    verify,
    view,
    /** The signed-in citizen for a request, or null. Admin tokens never match. */
    fromRequest(req) {
      const header = req.get('authorization') || '';
      return header.startsWith('Bearer ') ? verify(header.slice(7)) : null;
    },

    async signup(body) {
      const name = cleanText(body.name, 'Name', { required: true, max: 60 });
      const phone = cleanPhone(body.phone);
      const email = cleanEmail(body.email);
      const ward = cleanText(body.ward, 'Area', { max: 80 });
      const language = LANGS.includes(body.language) ? body.language : 'Hinglish';
      const password = cleanPassword(body.password);
      if (users.some((user) => user.phone === phone)) throw new AccountError('An account with this mobile number already exists. Sign in instead.', 409);
      if (email && users.some((user) => user.email === email)) throw new AccountError('An account with this email already exists. Sign in instead.', 409);
      const salt = crypto.randomBytes(16).toString('hex');
      const user = {
        id: crypto.randomUUID(), name, phone, email, ward, language,
        salt, passwordHash: await hash(password, salt),
        settings: { ...DEFAULT_SETTINGS }, createdAt: new Date(now()).toISOString(),
      };
      users.push(user);
      save();
      return { ...issue(user), user: view(user) };
    },

    async login(body) {
      const id = cleanText(body.id, 'Phone or email', { required: true, max: 120 });
      const password = typeof body.password === 'string' ? body.password : '';
      let user = null;
      if (id.includes('@')) user = users.find((candidate) => candidate.email === id.toLowerCase());
      else { try { const phone = cleanPhone(id); user = users.find((candidate) => candidate.phone === phone); } catch (error) { user = null; } }
      // Hash even when the account is missing so timing does not reveal which numbers are registered.
      const salt = user ? user.salt : 'x'.repeat(32);
      const candidate = await hash(password, salt);
      const ok = user && crypto.timingSafeEqual(Buffer.from(candidate, 'hex'), Buffer.from(user.passwordHash, 'hex'));
      if (!ok) throw new AccountError('Phone, email or password is incorrect.', 401);
      return { ...issue(user), user: view(user) };
    },

    update(user, body) {
      if (body.name !== undefined) user.name = cleanText(body.name, 'Name', { required: true, max: 60 });
      if (body.ward !== undefined) user.ward = cleanText(body.ward, 'Area', { max: 80 });
      if (body.email !== undefined) {
        const email = cleanEmail(body.email);
        if (email && users.some((other) => other.id !== user.id && other.email === email)) throw new AccountError('That email is already used by another account.', 409);
        user.email = email;
      }
      if (body.language !== undefined) { if (!LANGS.includes(body.language)) throw new AccountError('Invalid language.'); user.language = body.language; }
      if (body.settings !== undefined) user.settings = cleanSettings(body.settings, user.settings);
      save();
      return view(user);
    },

    async remove(user, password) {
      const candidate = await hash(typeof password === 'string' ? password : '', user.salt);
      if (!crypto.timingSafeEqual(Buffer.from(candidate, 'hex'), Buffer.from(user.passwordHash, 'hex'))) throw new AccountError('Password is incorrect.', 401);
      users = users.filter((other) => other.id !== user.id);
      save();
    },
  };
}

module.exports = { createAccounts, AccountError };
