'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { withServer, validComplaint } = require('./helpers');

const signup = { name: 'Aarav Sharma', phone: '+91 98104 22190', ward: 'Sector 12', language: 'Hinglish', password: 'correct-horse' };
const bearer = (token) => ({ Authorization: `Bearer ${token}` });

test('sign up, sign in by phone or email, and read the profile', async () => {
  await withServer(async ({ api }) => {
    const created = await api('/api/auth/signup', { method: 'POST', body: { ...signup, email: 'Aarav@Citizen.in' } });
    assert.equal(created.status, 201);
    assert.equal(created.data.user.phone, '9810422190');
    assert.equal(created.data.user.email, 'aarav@citizen.in');
    assert.equal(created.data.user.passwordHash, undefined);
    assert.equal((await api('/api/auth/login', { method: 'POST', body: { id: '98104 22190', password: signup.password } })).status, 200);
    assert.equal((await api('/api/auth/login', { method: 'POST', body: { id: 'AARAV@citizen.in', password: signup.password } })).status, 200);
    assert.equal((await api('/api/auth/login', { method: 'POST', body: { id: '9810422190', password: 'wrong-password' } })).status, 401);
    const me = await api('/api/me', { headers: bearer(created.data.token) });
    assert.equal(me.data.user.name, 'Aarav Sharma');
  });
});

test('email is optional, but number, password and duplicates are checked', async () => {
  await withServer(async ({ api }) => {
    assert.equal((await api('/api/auth/signup', { method: 'POST', body: signup })).status, 201);
    assert.equal((await api('/api/auth/signup', { method: 'POST', body: signup })).status, 409);
    assert.equal((await api('/api/auth/signup', { method: 'POST', body: { ...signup, phone: '12345' } })).status, 400);
    assert.equal((await api('/api/auth/signup', { method: 'POST', body: { ...signup, phone: '9000000001', password: 'short' } })).status, 400);
    assert.equal((await api('/api/auth/signup', { method: 'POST', body: { ...signup, phone: '9000000002', email: 'not-an-email' } })).status, 400);
  });
});

test('an admin token is not a citizen session and vice versa', async () => {
  await withServer(async ({ api }) => {
    const admin = await api('/api/admin/login', { method: 'POST', body: { password: 'test-secret' } });
    assert.equal((await api('/api/me', { headers: bearer(admin.data.token) })).status, 401);
    const user = await api('/api/auth/signup', { method: 'POST', body: signup });
    assert.equal((await api('/api/admin/complaints', { headers: bearer(user.data.token) })).status, 401);
  });
});

test('a signed-in complaint carries the account and appears under My reports', async () => {
  await withServer(async ({ api }) => {
    const user = await api('/api/auth/signup', { method: 'POST', body: signup });
    const filed = await api('/api/complaints', { method: 'POST', headers: bearer(user.data.token), body: validComplaint() });
    assert.equal(filed.status, 201);
    const mine = await api('/api/me/complaints', { headers: bearer(user.data.token) });
    assert.equal(mine.data.submitted, 1);
    assert.equal(mine.data.resolved, 0);
    assert.equal(mine.data.complaints[0].id, filed.data.id);
    assert.equal(mine.data.complaints[0].userId, undefined);
  });
});

test('settings are saved, and deleting the account unlinks complaints but keeps them', async () => {
  await withServer(async ({ api, store }) => {
    const user = await api('/api/auth/signup', { method: 'POST', body: signup });
    const headers = bearer(user.data.token);
    const patched = await api('/api/me', { method: 'PATCH', headers, body: { settings: { readback: false, crashWatch: false } } });
    assert.equal(patched.data.user.settings.readback, false);
    assert.equal(patched.data.user.settings.hinglish, true);
    const filed = await api('/api/complaints', { method: 'POST', headers, body: validComplaint() });
    assert.equal((await api('/api/me', { method: 'DELETE', headers, body: { password: 'nope-nope' } })).status, 401);
    assert.equal((await api('/api/me', { method: 'DELETE', headers, body: { password: signup.password } })).status, 200);
    assert.equal((await api('/api/me', { headers })).status, 401);
    const kept = store.getById(filed.data.id);
    assert.ok(kept);
    assert.equal(kept.userId, undefined);
    assert.equal(kept.contactPhone, '');
  });
});

test('complaints filed before signing in are claimed with their token, and only with it', async () => {
  await withServer(async ({ api }) => {
    const anonymous = await api('/api/complaints', { method: 'POST', body: validComplaint() });
    const other = await api('/api/complaints', { method: 'POST', body: validComplaint({ landmark: 'Sector 40' }) });
    const user = await api('/api/auth/signup', { method: 'POST', body: signup });
    const headers = bearer(user.data.token);
    const claim = await api('/api/me/claim', { method: 'POST', headers, body: { items: [
      { id: anonymous.data.id, token: anonymous.data.token },
      { id: other.data.id, token: 'wrong-token' },
    ] } });
    assert.equal(claim.data.claimed, 1);
    const mine = await api('/api/me/complaints', { headers });
    assert.deepEqual(mine.data.complaints.map((c) => c.id), [anonymous.data.id]);
    // A second account cannot take it over.
    const second = await api('/api/auth/signup', { method: 'POST', body: { ...signup, phone: '9000000009' } });
    const again = await api('/api/me/claim', { method: 'POST', headers: bearer(second.data.token), body: { items: [{ id: anonymous.data.id, token: anonymous.data.token }] } });
    assert.equal(again.data.claimed, 0);
    assert.equal((await api('/api/me/claim', { method: 'POST', body: { items: [] } })).status, 401);
  });
});
