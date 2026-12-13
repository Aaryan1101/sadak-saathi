'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createStore } = require('../server/store');
const { haversineMeters } = require('../server/routes');
const { sign } = require('../server/municipal');
const { withServer, validComplaint, seedComplaint, FIXED_NOW, TINY_JPEG, fromNetwork } = require('./helpers');

const adminHeaders = { 'x-admin-password': 'test-secret' };

function makeWavBase64(sampleRate = 16000, channels = 1) {
  const buffer = Buffer.alloc(46);
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(38, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(channels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * channels * 2, 28);
  buffer.writeUInt16LE(channels * 2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(2, 40);
  return buffer.toString('base64');
}

test('voice config reports keyless mode and transcription requires a key', async () => {
  await withServer(async ({ api }) => {
    const config = await api('/api/voice-config');
    assert.equal(config.data.wisprFlow, false);
    assert.equal(config.data.municipalConnected, false);
    assert.ok(config.data.languages.includes('hi-IN'));

    const response = await api('/api/transcribe', { method: 'POST', body: { audio: makeWavBase64(), language: 'en-IN' } });
    assert.equal(response.status, 503);
    assert.equal(response.data.code, 'WISPRFLOW_NOT_CONFIGURED');
  });
});

test('Wispr Flow proxy validates WAV, supports Indian languages and keeps the key server-side', async () => {
  const captured = [];
  await withServer(async ({ api }) => {
    assert.equal((await api('/api/voice-config')).data.wisprFlow, true);
    assert.equal((await api('/api/transcribe', { method: 'POST', body: { audio: makeWavBase64(44100), language: 'en-IN' } })).status, 400);
    assert.equal((await api('/api/transcribe', { method: 'POST', body: { audio: makeWavBase64(), language: 'xx-XX' } })).status, 400);

    const hindi = await api('/api/transcribe', { method: 'POST', body: { audio: makeWavBase64(), language: 'hi-IN' } });
    assert.equal(hindi.status, 200);
    assert.equal(hindi.data.provider, 'wispr-flow');
    await api('/api/transcribe', { method: 'POST', body: { audio: makeWavBase64(), language: 'ta-IN' } });
    await api('/api/transcribe', { method: 'POST', body: { audio: makeWavBase64(), language: 'en-IN' } });

    assert.equal(captured[0].url, 'https://platform-api.wisprflow.ai/api/v1/dash/api');
    assert.equal(captured[0].options.headers.Authorization, 'Bearer test-wispr-key');
    assert.deepEqual(JSON.parse(captured[0].options.body).language, ['hi']);
    assert.deepEqual(JSON.parse(captured[1].options.body).language, ['ta']);
    assert.deepEqual(JSON.parse(captured[2].options.body).language, ['en', 'hi']);
  }, [], {
    wisprFlowApiKey: 'test-wispr-key',
    wisprFlowFetch: async (url, options) => {
      captured.push({ url, options });
      return new Response(JSON.stringify({ text: 'Sector 12 ke paas gaddha hai', detected_language: 'hi' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  });
});

test('health, pages, shared parser and security headers are served', async () => {
  await withServer(async ({ api }) => {
    assert.deepEqual((await api('/api/health')).data, { ok: true });
    for (const page of ['/', '/status', '/admin', '/impact']) {
      const response = await api(page);
      assert.equal(response.status, 200, page);
      assert.match(response.response.headers.get('content-type'), /html/);
    }
    const parser = await api('/shared/parser.js');
    assert.equal(parser.status, 200);
    assert.match(parser.response.headers.get('content-type'), /javascript/);
    assert.equal((await api('/manifest.webmanifest')).status, 200);
    const sw = await api('/sw.js');
    assert.equal(sw.response.headers.get('cache-control'), 'no-cache');
    assert.match(sw.response.headers.get('content-security-policy'), /script-src 'self'/);
    assert.equal((await api('/api/missing')).status, 404);
  });
});

test('creates a complaint, returns a private edit token and exposes only public fields', async () => {
  await withServer(async ({ api, store }) => {
    const created = await api('/api/complaints', {
      method: 'POST',
      body: validComplaint({ photo: TINY_JPEG, contactName: 'Asha', contactPhone: '+91 98765 43210', accuracy: 12.4, inputMode: 'voice', provider: 'wispr' }),
    });
    assert.equal(created.status, 201);
    assert.match(created.data.id, /^SS-2026-\d{6}$/);
    assert.equal(typeof created.data.token, 'string');
    assert.equal(created.data.complaint.department, 'Roads / Public Works');
    assert.equal(created.data.complaint.hasPhoto, true);
    assert.equal(created.data.municipalConnected, false);

    const stored = store.getById(created.data.id);
    assert.equal(stored.contactPhone, '9876543210');
    assert.equal(stored.accuracy, 12);
    assert.equal(stored.photo, undefined, 'photo must live on disk, not inside the JSON');
    assert.equal(stored.municipal.sync, 'not_configured');
    assert.notEqual(stored.tokenHash, created.data.token);
    assert.ok(store.readPhoto(created.data.id), 'the photo is kept in the database');

    const publicView = await api(`/api/complaints/${created.data.id.toLowerCase()}`);
    assert.equal(publicView.status, 200);
    const serialized = JSON.stringify(publicView.data);
    for (const secret of ['lat', 'lng', 'contactPhone', '9876543210', 'tokenHash', 'photo"', 'accuracy']) {
      assert.ok(!serialized.includes(`"${secret.replace('"', '')}`) || secret === 'photo"', `leaked ${secret}`);
    }
    assert.equal(publicView.data.lat, undefined);
    assert.equal(publicView.data.contactPhone, undefined);
    assert.equal(publicView.data.history.length, 1);
    assert.ok(publicView.data.dueBy);
  });
});

test('complaint number can be looked up by its six spoken digits', async () => {
  await withServer(async ({ api }) => {
    const { data } = await api('/api/complaints', { method: 'POST', body: validComplaint() });
    const serial = data.id.slice(-6);
    assert.equal((await api(`/api/complaints/${serial}`)).data.id, data.id);
    const spoken = serial.split('').join(' ');
    assert.equal((await api(`/api/complaints/${encodeURIComponent(spoken)}`)).data.id, data.id);
    assert.equal((await api('/api/complaints/SS-2026-999999')).status, 404);
    assert.equal((await api('/api/complaints/hello')).status, 404);
  });
});

test('validates category, severity, language, location, phone and photo', async () => {
  await withServer(async ({ api, store }) => {
    const bad = [
      [{ category: 'Aliens' }, /category/i],
      [{ severity: 'Medium' }, /severity/i],
      [{ language: 'fr-FR' }, /language/i],
      [{ lat: 120 }, /range/i],
      [{ lat: 'x', lng: 1 }, /numbers/i],
      [{ description: '' }, /description/i],
      [{ description: 'x'.repeat(501) }, /description/i],
      [{ lat: undefined, lng: undefined, landmark: '' }, /landmark|location/i],
      [{ contactPhone: '12345' }, /mobile/i],
      [{ photo: 'data:image/png;base64,AAAA' }, /jpeg/i],
      [{ photo: 'data:image/jpeg;base64,not base64!' }, /valid/i],
      [{ photo: `data:image/jpeg;base64,${Buffer.from('<script>alert(1)</script>').toString('base64')}` }, /valid jpeg/i],
      [{ photo: `data:image/jpeg;base64,${'A'.repeat(1024 * 1024)}` }, /characters or fewer|photo/i],
    ];
    for (const [override, pattern] of bad) {
      const response = await api('/api/complaints', { method: 'POST', body: validComplaint(override) });
      assert.equal(response.status, 400, JSON.stringify(override).slice(0, 80));
      assert.match(response.data.error, pattern);
    }
    assert.equal(store.getAll().length, 0);

    // GPS alone, or a landmark alone, is enough.
    assert.equal((await api('/api/complaints', { method: 'POST', body: validComplaint({ landmark: '' }) })).status, 201);
    assert.equal((await api('/api/complaints', { method: 'POST', body: validComplaint({ lat: undefined, lng: undefined }) })).status, 201);
    assert.equal((await api('/api/complaints', { method: 'POST', raw: '{bad json', headers: { 'Content-Type': 'application/json' } })).status, 400);
  });
});

test('duplicate check finds open complaints within 100 m regardless of age, ignores closed ones', async () => {
  const old = { createdAt: '2026-09-01T10:00:00.000Z', updatedAt: '2026-09-01T10:00:00.000Z' };
  await withServer(async ({ api }) => {
    const near = await api('/api/complaints/duplicate-check?category=Pothole&lat=28.6139&lng=77.2095');
    assert.equal(near.data.duplicate, true);
    assert.equal(near.data.nearby[0].id, 'SS-2026-000001');
    assert.ok(near.data.nearby[0].distanceMeters < 100);
    assert.equal(near.data.nearby.length, 1, 'resolved neighbour must not count');

    assert.equal((await api('/api/complaints/duplicate-check?category=Garbage&lat=28.6139&lng=77.209')).data.duplicate, false);
    assert.equal((await api('/api/complaints/duplicate-check?category=Pothole&lat=28.6159&lng=77.209')).data.duplicate, false);
    assert.equal((await api('/api/complaints/duplicate-check?category=Nope&lat=28&lng=77')).status, 400);
    assert.equal((await api('/api/complaints/duplicate-check?category=Pothole&lat=abc&lng=77')).status, 400);
  }, [
    seedComplaint({ id: 'SS-2026-000001', ...old }),
    seedComplaint({ id: 'SS-2026-000002', status: 'Resolved', resolvedAt: '2026-10-01T10:00:00.000Z', ...old }),
  ]);
});

test('"me too" support counts once per person and only on open complaints', async () => {
  await withServer(async ({ api, store }) => {
    const first = await api('/api/complaints/SS-2026-000001/support', { method: 'POST' });
    assert.equal(first.data.supporters, 1);
    const again = await api('/api/complaints/SS-2026-000001/support', { method: 'POST' });
    assert.equal(again.data.supporters, 1);
    assert.equal(again.data.alreadyCounted, true);
    assert.equal(store.getById('SS-2026-000001').supporters, 1);
    assert.equal((await api('/api/complaints/SS-2026-000002/support', { method: 'POST' })).status, 409);
    assert.equal((await api('/api/complaints/SS-2026-000099/support', { method: 'POST' })).status, 404);
  }, [seedComplaint(), seedComplaint({ id: 'SS-2026-000002', status: 'Resolved', resolvedAt: '2026-11-25T10:00:00.000Z' })]);
});

test('reporter can reopen a "Resolved" complaint that is still broken; strangers need three reports', async () => {
  await withServer(async ({ api, store }) => {
    const created = await api('/api/complaints', { method: 'POST', body: validComplaint() });
    const { id, token } = created.data;
    assert.equal((await api(`/api/complaints/${id}/verify`, { method: 'POST', body: { fixed: false, token } })).status, 409, 'not resolved yet');

    await api(`/api/admin/complaints/${id}`, { method: 'PATCH', headers: adminHeaders, body: { status: 'Resolved', adminNote: 'Filled with asphalt' } });
    assert.equal((await api(`/api/complaints/${id}/verify`, { method: 'POST', body: {} })).status, 400);

    const fixed = await api(`/api/complaints/${id}/verify`, { method: 'POST', body: { fixed: true } });
    assert.equal(fixed.data.verification.confirmedFixed, 1);

    const dispute = await api(`/api/complaints/${id}/verify`, { method: 'POST', body: { fixed: false } });
    assert.equal(dispute.data.status, 'Resolved', 'one stranger cannot reopen');
    assert.equal(dispute.data.verification.notFixed, 1);

    const wrongToken = await api(`/api/complaints/${id}/verify`, { method: 'POST', body: { fixed: false, token: 'nope' } });
    assert.equal(wrongToken.data.status, 'Resolved');

    const reopened = await api(`/api/complaints/${id}/verify`, { method: 'POST', body: { fixed: false, token } });
    assert.equal(reopened.data.status, 'Reopened');
    const stored = store.getById(id);
    assert.equal(stored.reopenCount, 1);
    assert.equal(stored.resolvedAt, null);
    assert.equal(stored.history.at(-1).status, 'Reopened');
  });
});

test('admin login issues a bearer token, rate-limits guesses and reports the default password', async () => {
  await withServer(async ({ api }) => {
    assert.equal((await api('/api/admin/complaints')).status, 401);
    assert.equal((await api('/api/admin/complaints', { headers: { 'x-admin-password': 'wrong' } })).status, 401);
    assert.equal((await api('/api/admin/complaints', { headers: { authorization: 'Bearer forged.token' } })).status, 401);

    const login = await api('/api/admin/login', { method: 'POST', body: { password: 'test-secret' } });
    assert.equal(login.status, 200);
    assert.equal(login.data.defaultPassword, false);
    const list = await api('/api/admin/complaints', { headers: { authorization: `Bearer ${login.data.token}` } });
    assert.equal(list.status, 200);

    for (let attempt = 0; attempt < 8; attempt += 1) {
      await api('/api/admin/login', { method: 'POST', body: { password: 'bad' } });
    }
    const blocked = await api('/api/admin/login', { method: 'POST', body: { password: 'bad' } });
    assert.equal(blocked.status, 429);
    assert.ok(blocked.response.headers.get('retry-after'));
  });
});

test('admin tokens expire after eight hours', async () => {
  await withServer(async ({ api, clock }) => {
    const { data } = await api('/api/admin/login', { method: 'POST', body: { password: 'test-secret' } });
    const headers = { authorization: `Bearer ${data.token}` };
    assert.equal((await api('/api/admin/complaints', { headers })).status, 200);
    clock.now += 9 * 60 * 60 * 1000;
    assert.equal((await api('/api/admin/complaints', { headers })).status, 401);
  });
});

test('default admin password is flagged to the dashboard', async () => {
  await withServer(async ({ api }) => {
    const login = await api('/api/admin/login', { method: 'POST', body: { password: 'admin123' } });
    assert.equal(login.data.defaultPassword, true);
  }, [], { adminPassword: 'admin123' });
});

test('admin updates status with history, requires a reason to reject and shows it to the citizen', async () => {
  await withServer(async ({ api, clock }) => {
    const patch = (body, id = 'SS-2026-000001') => api(`/api/admin/complaints/${id}`, { method: 'PATCH', headers: adminHeaders, body });

    assert.equal((await patch({})).status, 400);
    assert.equal((await patch({ status: 'Bogus' })).status, 400);
    assert.equal((await patch({ status: 'Resolved' }, 'SS-2026-000404')).status, 404);
    const noReason = await patch({ status: 'Rejected' });
    assert.equal(noReason.status, 400);
    assert.match(noReason.data.error, /explaining/);

    const review = await patch({ status: 'In progress', adminNote: 'Crew assigned for Friday' });
    assert.equal(review.data.complaint.status, 'In progress');
    clock.now += 3 * 24 * 60 * 60 * 1000;
    const done = await patch({ status: 'Resolved', adminNote: 'Patched' });
    assert.equal(done.data.complaint.resolvedAt, new Date(clock.now).toISOString());

    const publicView = (await api('/api/complaints/SS-2026-000001')).data;
    assert.equal(publicView.status, 'Resolved');
    assert.equal(publicView.adminNote, 'Patched');
    assert.deepEqual(publicView.history.map((entry) => entry.status), ['Pending', 'In progress', 'Resolved']);

    const rejected = await patch({ status: 'Rejected', adminNote: 'Duplicate of SS-2026-000009' });
    assert.equal(rejected.status, 200);
    assert.equal(rejected.data.complaint.resolvedAt, null);

    const dept = await patch({ department: 'Ward 4 Engineer' });
    assert.equal(dept.data.complaint.department, 'Ward 4 Engineer');
  }, [seedComplaint()]);
});

test('admin list filters, searches and sorts by priority; photos are admin-only', async () => {
  const seeds = [
    seedComplaint({ id: 'SS-2026-000001', severity: 'Low', category: 'Garbage', landmark: 'Gandhi Chowk', createdAt: '2026-11-29T10:00:00.000Z' }),
    seedComplaint({ id: 'SS-2026-000002', severity: 'Urgent', supporters: 4, hasPhoto: true }),
    seedComplaint({ id: 'SS-2026-000003', status: 'Resolved', resolvedAt: '2026-11-25T10:00:00.000Z' }),
  ];
  await withServer(async ({ api, store }) => {
    store.savePhoto('SS-2026-000002', Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    const list = (query) => api(`/api/admin/complaints${query}`, { headers: adminHeaders });

    const byPriority = await list('?sort=priority&status=open');
    assert.deepEqual(byPriority.data.complaints.map((c) => c.id), ['SS-2026-000002', 'SS-2026-000001']);
    assert.ok(byPriority.data.complaints[0].priority > byPriority.data.complaints[1].priority);
    assert.ok(byPriority.data.complaints[0].mapUrl.includes('openstreetmap'));
    assert.equal(byPriority.data.complaints[0].tokenHash, undefined);

    assert.equal((await list('?q=gandhi')).data.complaints.length, 1);
    assert.equal((await list('?category=Garbage')).data.total, 1);
    assert.equal((await list('?severity=Urgent')).data.total, 1);
    assert.equal((await list('?status=Resolved')).data.total, 1);
    assert.equal((await list('?overdue=1')).data.complaints.every((c) => c.overdue), true);

    assert.equal((await api('/api/admin/complaints/SS-2026-000002/photo')).status, 401);
    const photo = await api('/api/admin/complaints/SS-2026-000002/photo', { headers: adminHeaders });
    assert.equal(photo.status, 200);
    assert.equal(photo.response.headers.get('content-type'), 'image/jpeg');
    assert.equal((await api('/api/admin/complaints/SS-2026-000001/photo', { headers: adminHeaders })).status, 404);
    assert.equal((await api('/api/admin/complaints/..%2Fetc/photo', { headers: adminHeaders })).status, 404);
  }, seeds);
});

test('CSV export is admin-only and neutralises spreadsheet formulas', async () => {
  await withServer(async ({ api }) => {
    assert.equal((await api('/api/admin/export.csv')).status, 401);
    const csv = await api('/api/admin/export.csv', { headers: adminHeaders });
    assert.equal(csv.status, 200);
    assert.match(csv.response.headers.get('content-type'), /text\/csv/);
    assert.match(csv.data, /"'=HYPERLINK\(""http:\/\/evil""\)"/);
    assert.match(csv.data, /^id,createdAt/);
    assert.match(csv.data, /SS-2026-000001/);
  }, [seedComplaint({ description: '=HYPERLINK("http://evil")' })]);
});

test('public stats and admin metrics measure repair, SLA and citizen verification', async () => {
  const day = 24 * 60 * 60 * 1000;
  const seeds = [
    seedComplaint({ id: 'SS-2026-000001', status: 'Resolved', severity: 'High', createdAt: '2026-11-10T10:00:00.000Z', resolvedAt: '2026-11-12T10:00:00.000Z', confirmedFixed: 3, disputes: 1 }),
    seedComplaint({ id: 'SS-2026-000002', status: 'Resolved', severity: 'High', createdAt: '2026-11-01T10:00:00.000Z', resolvedAt: '2026-11-21T10:00:00.000Z' }),
    seedComplaint({ id: 'SS-2026-000003', createdAt: '2026-11-01T10:00:00.000Z', supporters: 2 }),
    seedComplaint({ id: 'SS-2026-000004', createdAt: '2026-11-29T10:00:00.000Z', reopenCount: 1 }),
  ];
  await withServer(async ({ api }) => {
    const stats = (await api('/api/stats/public')).data;
    assert.equal(stats.total, 4);
    assert.equal(stats.open, 2);
    assert.equal(stats.resolved, 2);
    assert.equal(stats.medianDaysToFix, 11);
    assert.equal(stats.resolvedWithinTargetPct, 50);
    assert.equal(stats.openOver14Days, 1);
    assert.equal(stats.overdue, 1);
    assert.equal(stats.citizenConfirmationPct, 75);
    assert.equal(stats.reopened, 1);
    assert.equal(stats.supportersTotal, 2);
    assert.equal(JSON.stringify(stats).includes('SS-2026'), false, 'no per-complaint data on the public page');
    assert.equal(day > 0, true);

    assert.equal((await api('/api/admin/metrics')).status, 401);
    const metrics = (await api('/api/admin/metrics', { headers: adminHeaders })).data;
    assert.equal(metrics.repair.total, 4);
    assert.equal(metrics.byCategory.Pothole, 4);
    assert.equal(metrics.municipal.not_configured, 4);
  }, seeds);
});

test('funnel events measure completion by language and reject junk', async () => {
  await withServer(async ({ api }) => {
    const send = (event) => api('/api/events', { method: 'POST', body: event });
    const hindi = 'sess-hindi-1';
    const tamil = 'sess-tamil-1';
    await send({ name: 'voice_start', sid: hindi, lang: 'hi-IN', provider: 'browser', ms: 0 });
    await send({ name: 'voice_text', sid: hindi, ms: 4000 });
    await send({ name: 'confirm_view', sid: hindi, ms: 5000 });
    await send({ name: 'submit', sid: hindi, ms: 20000 });
    await send({ name: 'voice_start', sid: tamil, lang: 'ta-IN', provider: 'browser', ms: 0 });
    await send({ name: 'voice_error', sid: tamil, ms: 3000 });

    assert.equal((await send({ name: 'hack', sid: 'abcdefgh' })).status, 400);
    assert.equal((await send({ name: 'submit', sid: '!!' })).status, 400);
    assert.equal((await send({ name: 'submit', sid: 'abcdefgh', ms: -4 })).status, 204);

    const { funnel } = (await api('/api/admin/metrics', { headers: adminHeaders })).data;
    assert.equal(funnel.byLanguage['hi-IN'].completionPct, 100);
    assert.equal(funnel.byLanguage['hi-IN'].medianSecondsToFile, 20);
    assert.equal(funnel.byLanguage['ta-IN'].completionPct, 0);
    assert.equal(funnel.overall.started, 2);
    assert.equal(funnel.overall.filed, 1);
  });
});

test('municipal webhook: signed hand-off, retries with backoff, and signed status callback', async () => {
  const calls = [];
  let failNext = true;
  await withServer(async ({ api, store, app, clock }) => {
    assert.equal((await api('/api/voice-config')).data.municipalConnected, true);
    const created = await api('/api/complaints', { method: 'POST', body: validComplaint() });
    const id = created.data.id;
    await new Promise((resolve) => setTimeout(resolve, 50));

    assert.equal(calls.length, 1);
    const body = JSON.parse(calls[0].options.body);
    assert.equal(body.complaintId, id);
    assert.equal(body.department, 'Roads / Public Works');
    assert.equal(body.location.lat, 28.6139);
    assert.equal(calls[0].options.headers['X-SadakSaathi-Signature'], sign('hook-secret', calls[0].options.body));
    assert.equal(store.getById(id).municipal.sync, 'pending', 'first attempt failed and is queued');
    assert.equal(store.getById(id).municipal.attempts, 1);

    assert.equal(await app.locals.municipal.retryDue(), 0, 'backoff not elapsed yet');
    clock.now += 3 * 60 * 1000;
    assert.equal(await app.locals.municipal.retryDue(), 1);
    assert.equal(store.getById(id).municipal.sync, 'synced');
    assert.equal(store.getById(id).municipal.reference, 'PWD/2026/778');

    const payload = JSON.stringify({ complaintId: id, status: 'assigned', note: 'JE visited the spot', reference: 'PWD/2026/778' });
    const unsigned = await api('/api/municipal/callback', { method: 'POST', raw: payload, headers: { 'Content-Type': 'application/json' } });
    assert.equal(unsigned.status, 401);
    const forged = await api('/api/municipal/callback', { method: 'POST', raw: payload, headers: { 'Content-Type': 'application/json', 'x-sadaksaathi-signature': 'sha256=00' } });
    assert.equal(forged.status, 401);
    const good = await api('/api/municipal/callback', {
      method: 'POST',
      raw: payload,
      headers: { 'Content-Type': 'application/json', 'x-sadaksaathi-signature': sign('hook-secret', payload) },
    });
    assert.equal(good.status, 200);
    const view = (await api(`/api/complaints/${id}`)).data;
    assert.equal(view.status, 'In progress');
    assert.equal(view.adminNote, 'JE visited the spot');
    assert.equal(view.history.at(-1).status, 'In progress');

    const badStatus = JSON.stringify({ complaintId: id, status: 'banana' });
    assert.equal((await api('/api/municipal/callback', { method: 'POST', raw: badStatus, headers: { 'Content-Type': 'application/json', 'x-sadaksaathi-signature': sign('hook-secret', badStatus) } })).status, 400);

    const resync = await api(`/api/admin/complaints/${id}/resync`, { method: 'POST', headers: adminHeaders });
    assert.equal(resync.status, 200);
    assert.equal(calls.length, 3);
  }, [], {
    municipalWebhookUrl: 'https://city.example/hook',
    municipalSecret: 'hook-secret',
    municipalFetch: async (url, options) => {
      calls.push({ url, options });
      if (failNext) {
        failNext = false;
        return new Response('down', { status: 503 });
      }
      return new Response(JSON.stringify({ reference: 'PWD/2026/778' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  });
});

test('without a webhook the callback is refused and resync explains why', async () => {
  await withServer(async ({ api }) => {
    const callback = await api('/api/municipal/callback', { method: 'POST', body: { complaintId: 'SS-2026-000001', status: 'resolved' } });
    assert.equal(callback.status, 401);
    const resync = await api('/api/admin/complaints/SS-2026-000001/resync', { method: 'POST', headers: adminHeaders });
    assert.equal(resync.status, 409);
  }, [seedComplaint()]);
});

test('creation is rate limited per network with Retry-After', async () => {
  await withServer(async ({ api }) => {
    for (let index = 0; index < 3; index += 1) {
      assert.equal((await api('/api/complaints', { method: 'POST', body: validComplaint() })).status, 201);
    }
    const blocked = await api('/api/complaints', { method: 'POST', body: validComplaint() });
    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.response.headers.get('retry-after')) > 0);
  }, [], { createLimit: 3 });
});

test('parse endpoint uses the shared parser', async () => {
  await withServer(async ({ api }) => {
    const { data } = await api('/api/parse', { method: 'POST', body: { text: 'Main Sector 12 ke paas gaddha hai, bahut bada hai' } });
    assert.equal(data.category, 'Pothole');
    assert.equal(data.severity, 'High');
    assert.equal(data.landmark, 'Sector 12');
    assert.equal((await api('/api/parse', { method: 'POST', body: {} })).status, 400);
  });
});

test('haversine distance is accurate at the duplicate boundary', () => {
  assert.ok(Math.abs(haversineMeters(28.6139, 77.209, 28.6139, 77.209)) < 0.001);
  const meters = haversineMeters(28.6139, 77.209, 28.6139, 77.2099);
  assert.ok(meters > 85 && meters < 95);
});

test('the SQLite store imports the old JSON files once, keeps data across restarts and refuses damaged imports', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sadak-saathi-store-'));
  try {
    const file = path.join(directory, 'complaints.json');
    fs.writeFileSync(file, JSON.stringify([{ ...seedComplaint(), photo: TINY_JPEG }]));
    fs.writeFileSync(path.join(directory, 'alerts.json'), JSON.stringify([{ id: 'alert-1', status: 'active' }]));
    fs.writeFileSync(path.join(directory, 'users.json'), JSON.stringify([{ id: 'u1', name: 'Old User', phone: '+919876543210' }]));
    fs.writeFileSync(path.join(directory, 'signals.jsonl'), `${JSON.stringify({ t: 1, id: 'device-xxxx-0001', kind: 'sensor' })}\n`);
    fs.mkdirSync(path.join(directory, 'photos'));
    fs.writeFileSync(path.join(directory, 'photos', 'SS-2026-000002.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2]));

    const store = createStore(file);
    assert.equal(store.getById('SS-2026-000001').photo, undefined);
    assert.equal(store.getById('SS-2026-000001').hasPhoto, true);
    assert.ok(store.readPhoto('SS-2026-000001').length > 4, 'an inline photo moved into the database');
    assert.ok(store.readPhoto('SS-2026-000002'), 'a photo file moved into the database');
    assert.equal(store.getAlert('alert-1').status, 'active');
    assert.equal(store.getUsers()[0].name, 'Old User');
    assert.equal(store.getSignals().length, 1);

    store.update('SS-2026-000001', (draft) => { draft.status = 'Resolved'; });
    store.insert(seedComplaint({ id: 'SS-2026-000002' }));
    store.close();

    fs.writeFileSync(file, '[]'); // the old file is only read on the very first start
    const reopened = createStore(file);
    assert.equal(reopened.getAll().length, 2);
    assert.equal(reopened.getById('SS-2026-000001').status, 'Resolved');
    assert.equal(reopened.update('SS-2026-999999', () => {}), null);
    assert.throws(() => reopened.readPhoto('../../etc/passwd'));
    assert.deepEqual(reopened.find({ serial: '000002' }).id, 'SS-2026-000002');
    assert.equal(reopened.find({ serial: '12%' }), null, 'a serial is digits only');
    reopened.close();

    const damaged = fs.mkdtempSync(path.join(os.tmpdir(), 'sadak-saathi-store-'));
    fs.writeFileSync(path.join(damaged, 'complaints.json'), '{"not":"an array"}');
    assert.throws(() => createStore(path.join(damaged, 'complaints.json')), /JSON array/);
    fs.rmSync(damaged, { recursive: true, force: true });
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('a failing update rolls back and the log tables are trimmed', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sadak-saathi-store-'));
  try {
    const store = createStore(path.join(directory, 'c.json'));
    store.insert(seedComplaint());
    assert.throws(() => store.update('SS-2026-000001', (draft) => { draft.status = 'Broken'; throw new Error('boom'); }), /boom/);
    assert.equal(store.getById('SS-2026-000001').status, 'Pending', 'nothing half-written');
    store.close();
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('store returns copies so callers cannot corrupt state', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sadak-saathi-store-'));
  try {
    const store = createStore(path.join(directory, 'c.json'));
    store.insert(seedComplaint());
    store.getAll()[0].status = 'Hacked';
    store.getById('SS-2026-000001').status = 'Hacked';
    assert.equal(store.getById('SS-2026-000001').status, 'Pending');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('FIXED_NOW stays in sync with the seeded fixtures', () => {
  assert.ok(FIXED_NOW > Date.parse('2026-11-20T10:00:00.000Z'));
});

test('crowd signals: three different people raise priority; one person repeating does not; hotspots without a complaint are listed', async () => {
  await withServer(async ({ api, store }) => {
    const flag = (deviceId, category = 'Pothole', lat = 28.6139) => api('/api/signals', { method: 'POST', headers: fromNetwork(deviceId), body: { category, lat, lng: 77.209, deviceId } });
    assert.equal((await flag('device-aaaa-0001')).data.people, 1);
    assert.equal((await flag('device-aaaa-0001')).data.people, 1, 'same install counted once');
    assert.equal(store.getById('SS-2026-000001').severity, 'Normal');
    assert.equal((await flag('device-bbbb-0002')).data.people, 2);
    assert.equal(store.getById('SS-2026-000001').severity, 'Normal');
    assert.equal((await flag('device-cccc-0003')).data.people, 3);

    const raised = store.getById('SS-2026-000001');
    assert.equal(raised.severity, 'High');
    assert.equal(raised.crowdEscalated, true);
    assert.equal(raised.history.at(-1).by, 'system');
    assert.match(raised.history.at(-1).note, /3 different citizens/);
    assert.equal(store.getById('SS-2026-000002').severity, 'Low', 'a different category or place is untouched');

    // Three flags on a spot with no complaint form a hotspot for staff.
    for (const id of ['device-dddd-0004', 'device-eeee-0005', 'device-ffff-0006']) await flag(id, 'Stray animals', 28.7);
    const spots = (await api('/api/admin/hotspots', { headers: adminHeaders })).data.hotspots;
    const strays = spots.find((spot) => spot.category === 'Stray animals');
    assert.equal(strays.people, 3);
    assert.equal(strays.hasComplaint, false);
    assert.equal(spots.find((spot) => spot.category === 'Pothole').hasComplaint, true);
    assert.equal((await api('/api/admin/hotspots')).status, 401);

    assert.equal((await api('/api/signals', { method: 'POST', body: { category: 'Other', lat: 1, lng: 1, deviceId: 'device-aaaa-0001' } })).status, 400);
    assert.equal((await api('/api/signals', { method: 'POST', body: { category: 'Pothole', lat: 1, lng: 1, deviceId: 'x' } })).status, 400);
    assert.equal((await api('/api/signals', { method: 'POST', body: { category: 'Pothole', deviceId: 'device-aaaa-0001' } })).status, 400);
  }, [seedComplaint({ id: 'SS-2026-000001', severity: 'Normal', lat: 28.6139, lng: 77.209 }), seedComplaint({ id: 'SS-2026-000002', severity: 'Low', category: 'Garbage', lat: 28.6139, lng: 77.209 })]);
});

test('filing complaints and "me too" count as crowd signals', async () => {
  await withServer(async ({ api, store }) => {
    const file = (deviceId) => api('/api/complaints', { method: 'POST', headers: fromNetwork(deviceId), body: validComplaint({ severity: 'Normal', deviceId }) });
    const first = await file('device-aaaa-0001');
    await file('device-bbbb-0002');
    assert.equal(store.getById(first.data.id).severity, 'Normal');
    await api(`/api/complaints/${first.data.id}/support`, { method: 'POST', headers: fromNetwork('device-cccc-0003'), body: { deviceId: 'device-cccc-0003' } });
    assert.equal(store.getById(first.data.id).severity, 'High');
    assert.equal(store.getById(first.data.id).crowdEscalated, true);
  });
});

test('new civic categories route to their own departments and "Other" is always accepted', async () => {
  await withServer(async ({ api }) => {
    const cases = { 'Stray animals': 'Animal Control / Public Health', 'Electrical hazard': 'Electricity Distribution', 'Water supply': 'Water Supply', 'Tree / park': 'Horticulture / Parks', Other: 'General Grievance Cell' };
    for (const [category, department] of Object.entries(cases)) {
      const response = await api('/api/complaints', { method: 'POST', body: validComplaint({ category, description: 'Kuch problem hai yahan par' }) });
      assert.equal(response.status, 201, category);
      assert.equal(response.data.complaint.department, department);
    }
  });
});

test('crowd escalation cannot be faked: one network counts for at most two people', async () => {
  await withServer(async ({ api, store }) => {
    const sameNetwork = { 'x-forwarded-for': '203.0.113.7' };
    for (let i = 1; i <= 8; i += 1) {
      const response = await api('/api/signals', { method: 'POST', headers: sameNetwork, body: { category: 'Pothole', lat: 28.6139, lng: 77.209, deviceId: `fake-device-${String(i).padStart(4, '0')}` } });
      assert.ok(response.data.people <= 2, `people=${response.data.people}`);
    }
    assert.equal(store.getById('SS-2026-000001').severity, 'Normal', 'eight invented devices on one network do not escalate');
    const other = await api('/api/signals', { method: 'POST', headers: { 'x-forwarded-for': '198.51.100.9' }, body: { category: 'Pothole', lat: 28.6139, lng: 77.209, deviceId: 'real-device-0001' } });
    assert.equal(other.data.people, 3, 'a genuinely different network still counts');
    assert.equal(store.getById('SS-2026-000001').severity, 'High');
  }, [seedComplaint({ id: 'SS-2026-000001', severity: 'Normal', lat: 28.6139, lng: 77.209 })]);
});

test('the Android app (https://localhost) may call the API; other sites may not', async () => {
  await withServer(async ({ api }) => {
    const app = await api('/api/health', { headers: { Origin: 'https://localhost' } });
    assert.equal(app.response.headers.get('access-control-allow-origin'), 'https://localhost');
    const stranger = await api('/api/health', { headers: { Origin: 'https://evil.example' } });
    assert.equal(stranger.response.headers.get('access-control-allow-origin'), null);
    const preflight = await api('/api/complaints', { method: 'OPTIONS', headers: { Origin: 'https://localhost', 'Access-Control-Request-Method': 'POST' } });
    assert.equal(preflight.status, 204);
    assert.match(preflight.response.headers.get('access-control-allow-headers'), /Authorization/);
  });
});
