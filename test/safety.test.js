'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { withServer, seedComplaint, fromNetwork } = require('./helpers');
const { normalizePhone } = require('../server/safety');

const adminHeaders = { 'x-admin-password': 'test-secret' };
const DEVICE = 'device-rider-0001';
const contacts = [{ name: 'Mummy', phone: '98765 43210' }, { name: 'Bhai', phone: '+91-91234-56789' }];
const alertBody = (overrides = {}) => ({ kind: 'crash', deviceId: DEVICE, lat: 28.6139, lng: 77.209, accuracy: 9, speedKmh: 52, impactG: 6.3, name: 'Rohit', language: 'hi-IN', contacts, ...overrides });

/** A fake SMS relay: records signed webhook posts, optionally failing the first few. */
function relay({ failFirst = 0 } = {}) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    if (calls.length <= failFirst) return { ok: false, status: 503 };
    return { ok: true, status: 200 };
  };
  return { calls, options: { alertWebhookUrl: 'https://relay.example/alerts', alertWebhookSecret: 's3cret', alertFetch: fetch, alertSleep: async () => {} } };
}

test('phone numbers are normalised to +91 E.164, bad ones rejected', () => {
  assert.equal(normalizePhone('98765 43210'), '+919876543210');
  assert.equal(normalizePhone('09876543210'), '+919876543210');
  assert.equal(normalizePhone('+91-91234-56789'), '+919123456789');
  assert.equal(normalizePhone('919876543210'), '+919876543210');
  assert.equal(normalizePhone('12345'), null);
  assert.equal(normalizePhone('abc'), null);
  assert.equal(normalizePhone('5876543210'), null);
});

test('alert creation validates kind, location, device and contacts', async () => {
  await withServer(async ({ api }) => {
    const post = (body) => api('/api/safety/alerts', { method: 'POST', body });
    assert.equal((await post(alertBody({ kind: 'party' }))).status, 400);
    assert.equal((await post(alertBody({ deviceId: 'x' }))).status, 400);
    assert.equal((await post(alertBody({ lat: undefined, lng: undefined }))).status, 400);
    assert.equal((await post(alertBody({ contacts: [] }))).status, 400);
    assert.equal((await post(alertBody({ contacts: [{ name: 'A', phone: '123' }] }))).status, 400);
    assert.equal((await post(alertBody({ contacts: [contacts[0], contacts[0]] }))).status, 400);
    assert.equal((await post(alertBody({ contacts: Array(6).fill(0).map((_, i) => ({ name: 'x', phone: `98765432${10 + i}` })) }))).status, 400);
  });
});

test('a crash alert is handed to the relay, signed, with a Hindi+English message and a tracking link', async () => {
  const sms = relay();
  await withServer(async ({ api, app, store }) => {
    const created = await api('/api/safety/alerts', { method: 'POST', body: alertBody() });
    assert.equal(created.status, 201);
    assert.equal(created.data.dispatch, 'queued');
    assert.match(created.data.trackUrl, /\/track\/[\w-]{20,}$/);
    await app.locals.dispatcher.whenIdle();

    assert.equal(sms.calls.length, 1);
    const [{ headers, body }] = sms.calls;
    assert.match(headers['X-SadakSaathi-Signature'], /^sha256=[0-9a-f]{64}$/);
    assert.equal(body.event, 'alert.created');
    assert.deepEqual(body.contacts.map((c) => c.phone), ['+919876543210', '+919123456789']);
    assert.match(body.message, /एक्सीडेंट/);
    assert.match(body.message, /may have been in a road accident/);
    assert.ok(body.message.includes(created.data.trackUrl));
    assert.equal(store.getAlert(created.data.id).dispatch.state, 'sent');
    // The response never echoes anyone's number.
    assert.ok(!JSON.stringify(created.data).includes('9876543210'));
  }, [], sms.options);
});

test('without a relay the app is told nothing was sent, so it can offer its own SMS', async () => {
  await withServer(async ({ api, store }) => {
    const created = await api('/api/safety/alerts', { method: 'POST', body: alertBody({ kind: 'sos' }) });
    assert.equal(created.data.dispatch, 'not_configured');
    assert.equal(store.getAlert(created.data.id).dispatch.state, 'not_configured');
  });
});

test('a test alert is recorded but never sent', async () => {
  const sms = relay();
  await withServer(async ({ api, app }) => {
    const created = await api('/api/safety/alerts', { method: 'POST', body: alertBody({ kind: 'test' }) });
    assert.equal(created.data.dispatch, 'skipped_test');
    await app.locals.dispatcher.whenIdle();
    assert.equal(sms.calls.length, 0);
    const view = await api(`/api/safety/track/${created.data.viewToken}`);
    assert.equal(view.data.kind, 'test');
  }, [], sms.options);
});

test('relay failures are retried and then reported as failed, not hidden', async () => {
  const sms = relay({ failFirst: 99 });
  await withServer(async ({ api, app, store }) => {
    const created = await api('/api/safety/alerts', { method: 'POST', body: alertBody() });
    await app.locals.dispatcher.whenIdle();
    assert.equal(sms.calls.length, 4);
    const saved = store.getAlert(created.data.id).dispatch;
    assert.equal(saved.state, 'failed');
    assert.equal(saved.attempts, 4);
  }, [], sms.options);

  const flaky = relay({ failFirst: 2 });
  await withServer(async ({ api, app, store }) => {
    const created = await api('/api/safety/alerts', { method: 'POST', body: alertBody() });
    await app.locals.dispatcher.whenIdle();
    assert.equal(store.getAlert(created.data.id).dispatch.state, 'sent');
    assert.equal(store.getAlert(created.data.id).dispatch.attempts, 3);
  }, [], flaky.options);
});

test('the contact page shows position and status only, updates need the owner token, links expire', async () => {
  await withServer(async ({ api, clock }) => {
    const { data } = await api('/api/safety/alerts', { method: 'POST', body: alertBody() });
    const view = await api(`/api/safety/track/${data.viewToken}`);
    assert.equal(view.status, 200);
    assert.equal(view.data.lat, 28.6139);
    assert.equal(view.data.status, 'active');
    const text = JSON.stringify(view.data);
    for (const secret of ['9876543210', 'Mummy', DEVICE, data.ownerToken, 'Hash']) assert.ok(!text.includes(secret), `leaked ${secret}`);

    assert.equal((await api('/api/safety/track/not-a-real-token-at-all')).status, 404);
    assert.equal((await api(`/api/safety/track/${data.ownerToken}`)).status, 404, 'the owner token is not a view token');

    const move = (ownerToken, lat) => api(`/api/safety/alerts/${data.id}/location`, { method: 'POST', body: { ownerToken, lat, lng: 77.21, speedKmh: 0 } });
    assert.equal((await move('wrong-token', 28.7)).status, 404);
    assert.equal((await move(data.viewToken, 28.7)).status, 404, 'a contact cannot move the pin');
    assert.equal((await move(data.ownerToken, 28.62)).status, 200);
    const after = await api(`/api/safety/track/${data.viewToken}`);
    assert.equal(after.data.lat, 28.62);
    assert.equal(after.data.trail.length, 2);

    clock.now += 49 * 60 * 60 * 1000;
    assert.equal((await api(`/api/safety/track/${data.viewToken}`)).status, 410);
  });
});

test('"I am safe" closes the alert, tells the contacts, and wipes their numbers', async () => {
  const sms = relay();
  await withServer(async ({ api, app, store }) => {
    const { data } = await api('/api/safety/alerts', { method: 'POST', body: alertBody() });
    await app.locals.dispatcher.whenIdle();
    const resolve = (body) => api(`/api/safety/alerts/${data.id}/resolve`, { method: 'POST', body });
    assert.equal((await resolve({ ownerToken: 'nope' })).status, 404);

    assert.equal((await resolve({ ownerToken: data.ownerToken, viewToken: data.viewToken, outcome: 'safe' })).status, 200);
    await app.locals.dispatcher.whenIdle();
    assert.equal(sms.calls.length, 2);
    assert.equal(sms.calls[1].body.event, 'alert.safe');
    assert.match(sms.calls[1].body.message, /सुरक्षित/);
    assert.deepEqual(sms.calls[1].body.contacts.map((c) => c.phone), ['+919876543210', '+919123456789']);

    const saved = store.getAlert(data.id);
    assert.equal(saved.status, 'resolved');
    assert.ok(saved.contacts.every((c) => c.masked && !c.phone.includes('98765')), 'numbers are masked once safe');
    assert.equal((await resolve({ ownerToken: data.ownerToken })).data.already, true);
    assert.equal(sms.calls.length, 2, 'closing twice does not message twice');
    const late = await api(`/api/safety/alerts/${data.id}/location`, { method: 'POST', body: { ownerToken: data.ownerToken, lat: 28.7, lng: 77.2 } });
    assert.equal(late.status, 409);
  }, [], sms.options);
});

test('numbers older than a week are masked even if nobody closed the alert', async () => {
  await withServer(async ({ api, clock, store }) => {
    const { data } = await api('/api/safety/alerts', { method: 'POST', body: alertBody({ kind: 'sos' }) });
    clock.now += 8 * 24 * 60 * 60 * 1000;
    await api('/api/safety/alerts', { method: 'POST', body: alertBody({ deviceId: 'device-rider-0002', kind: 'sos' }) });
    assert.ok(store.getAlert(data.id).contacts.every((c) => c.masked));
  });
});

test('alerts are rate limited per phone and per network', async () => {
  await withServer(async ({ api }) => {
    for (let i = 0; i < 6; i += 1) assert.equal((await api('/api/safety/alerts', { method: 'POST', body: alertBody({ kind: 'test' }) })).status, 201);
    assert.equal((await api('/api/safety/alerts', { method: 'POST', body: alertBody({ kind: 'test' }) })).status, 429);
  });
});

test('admin alert list needs a login and never shows phone numbers', async () => {
  await withServer(async ({ api }) => {
    await api('/api/safety/alerts', { method: 'POST', body: alertBody() });
    assert.equal((await api('/api/admin/alerts')).status, 401);
    const list = await api('/api/admin/alerts', { headers: adminHeaders });
    assert.equal(list.data.alerts.length, 1);
    assert.equal(list.data.alerts[0].contacts, 2);
    assert.ok(!JSON.stringify(list.data).includes('9876543210'));
  });
});

// ---- road sensing ----------------------------------------------------------------------------

test('phone-sensed rough spots warn drivers only once two different networks agree, and never file complaints', async () => {
  await withServer(async ({ api, store }) => {
    const bump = (device, lat = 28.6139, speedKmh = 35, strength = 2) => api('/api/road-events', { method: 'POST', headers: fromNetwork(device), body: { deviceId: device, lat, lng: 77.209, speedKmh, strength } });
    assert.equal((await bump('device-aaaa-0001', 28.6139, 5)).data.counted, false, 'standing still says nothing about the road');
    assert.equal((await bump('device-aaaa-0001')).data.counted, true);
    assert.equal((await bump('device-aaaa-0001')).data.counted, false, 'the same phone over the same bump is counted once');

    const hazards = async () => (await api('/api/hazards?lat=28.6139&lng=77.209&radius=400')).data.hazards;
    assert.equal((await hazards()).length, 0, 'one person is not enough to warn others');
    await bump('device-bbbb-0002');
    const found = await hazards();
    assert.equal(found.length, 1);
    assert.equal(found[0].source, 'sensed');
    assert.equal(found[0].people, 2);

    assert.equal(store.getAll().length, 0, 'sensing never creates a complaint');
    const hot = (await api('/api/admin/hotspots', { headers: adminHeaders })).data.hotspots;
    assert.equal(hot.length, 0, 'and is not mixed into citizen hotspots');
    const rough = (await api('/api/admin/road-roughness', { headers: adminHeaders })).data.spots;
    assert.equal(rough.length, 1);
    assert.equal((await api('/api/admin/road-roughness')).status, 401);
  });
});

test('one network cannot fake a rough road', async () => {
  await withServer(async ({ api }) => {
    const same = { 'x-forwarded-for': '203.0.113.9' };
    for (let i = 1; i <= 6; i += 1) {
      await api('/api/road-events', { method: 'POST', headers: same, body: { deviceId: `device-fake-000${i}`, lat: 28.6139, lng: 77.209, speedKmh: 40, strength: 3 } });
    }
    // Two phones from one network count as two people (shared mobile networks are real) but no more.
    const hazards = (await api('/api/hazards?lat=28.6139&lng=77.209')).data.hazards;
    assert.ok(hazards.every((h) => h.people <= 2));
  });
});

test('hazards combine open complaints and sensed spots, nearest first, without repeating a covered spot', async () => {
  await withServer(async ({ api }) => {
    for (const device of ['device-aaaa-0001', 'device-bbbb-0002']) {
      await api('/api/road-events', { method: 'POST', headers: fromNetwork(device), body: { deviceId: device, lat: 28.6141, lng: 77.209, speedKmh: 40, strength: 3 } });
      await api('/api/road-events', { method: 'POST', headers: fromNetwork(device), body: { deviceId: device, lat: 28.6200, lng: 77.209, speedKmh: 40, strength: 1 } });
    }
    const list = (await api('/api/hazards?lat=28.6139&lng=77.209&radius=1000')).data.hazards;
    assert.deepEqual(list.map((h) => h.source), ['complaint', 'sensed'], 'the sensed spot beside the complaint is not repeated, the far one is kept');
    assert.ok(list[0].distance <= list[1].distance);
    assert.equal(list[0].category, 'Pothole');
    assert.equal((await api('/api/hazards?lat=abc&lng=77')).status, 400);
    // A closed complaint is no longer a hazard.
  }, [seedComplaint({ id: 'SS-2026-000001', lat: 28.6140, lng: 77.209 }), seedComplaint({ id: 'SS-2026-000002', status: 'Resolved', lat: 28.6139, lng: 77.2092 })]);
});
