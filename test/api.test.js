'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { createApp } = require('../server');
const { createStore } = require('../server/store');
const { haversineMeters } = require('../server/routes');

const FIXED_NOW = Date.parse('2026-11-30T10:00:00.000Z');

async function withServer(run, seed = [], options = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sadak-saathi-test-'));
  const store = createStore(path.join(directory, 'complaints.json'));
  if (seed.length) store.saveAll(seed);
  const app = createApp({
    store,
    adminPassword: 'test-secret',
    wisprFlowApiKey: '',
    now: () => FIXED_NOW,
    ...options,
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    await run(base, store);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

function validComplaint(overrides = {}) {
  return {
    category: 'Pothole',
    severity: 'High',
    landmark: 'Sector 12',
    description: 'Main Sector 12 ke paas gaddha hai, bahut bada hai',
    lat: 28.6139004,
    lng: 77.2090004,
    language: 'en-IN',
    ...overrides,
  };
}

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

async function postComplaint(base, overrides = {}) {
  const response = await fetch(`${base}/api/complaints`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(validComplaint(overrides)),
  });
  return { response, data: await response.json() };
}

test('voice config reports keyless mode and transcription requires a key', async () => {
  await withServer(async (base) => {
    const config = await fetch(`${base}/api/voice-config`);
    assert.deepEqual(await config.json(), { wisprFlow: false });

    const response = await fetch(`${base}/api/transcribe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ audio: makeWavBase64(), language: 'en-IN' }),
    });
    assert.equal(response.status, 503);
    assert.equal((await response.json()).code, 'WISPRFLOW_NOT_CONFIGURED');
  });
});

test('Wispr Flow proxy validates WAV and keeps the API key server-side', async () => {
  let captured;
  await withServer(async (base) => {
    const config = await fetch(`${base}/api/voice-config`);
    assert.deepEqual(await config.json(), { wisprFlow: true });

    const invalid = await fetch(`${base}/api/transcribe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ audio: makeWavBase64(44100), language: 'en-IN' }),
    });
    assert.equal(invalid.status, 400);

    const response = await fetch(`${base}/api/transcribe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ audio: makeWavBase64(), language: 'hi-IN' }),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      text: 'Sector 12 ke paas gaddha hai',
      detectedLanguage: 'hi',
      provider: 'wispr-flow',
    });

    assert.equal(captured.url, 'https://platform-api.wisprflow.ai/api/v1/dash/api');
    assert.equal(captured.options.headers.Authorization, 'Bearer test-wispr-key');
    const body = JSON.parse(captured.options.body);
    assert.deepEqual(body.language, ['hi']);
    assert.equal(body.context.app.name, 'Sadak Saathi');
    assert.ok(body.context.dictionary_context.includes('gaddha'));
  }, [], {
    wisprFlowApiKey: 'test-wispr-key',
    wisprFlowFetch: async (url, options) => {
      captured = { url, options };
      return new Response(JSON.stringify({
        text: 'Sector 12 ke paas gaddha hai',
        detected_language: 'hi',
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  });
});

test('health and extensionless product routes work', async () => {
  await withServer(async (base) => {
    const health = await fetch(`${base}/api/health`);
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { ok: true });

    for (const route of ['/', '/status', '/admin']) {
      const response = await fetch(`${base}${route}`);
      assert.equal(response.status, 200);
      assert.match(response.headers.get('content-type'), /text\/html/);
    }
  });
});

test('creates a complaint and exposes only public fields', async () => {
  await withServer(async (base) => {
    const { response, data } = await postComplaint(base, {
      photo: 'data:image/jpeg;base64,/9j/2Q==',
    });
    assert.equal(response.status, 201);
    assert.match(data.id, /^SS-2026-\d{6}$/);
    assert.equal(data.complaint.status, 'Pending');
    assert.equal(data.complaint.lat, 28.6139);
    assert.equal(data.complaint.lng, 77.209);

    const publicResponse = await fetch(`${base}/api/complaints/${data.id}`);
    const publicData = await publicResponse.json();
    assert.deepEqual(Object.keys(publicData).sort(), [
      'adminNote', 'category', 'createdAt', 'id', 'landmark', 'severity', 'status', 'updatedAt',
    ]);
    assert.equal(publicData.photo, undefined);
    assert.equal(publicData.lat, undefined);
    assert.equal(publicData.description, undefined);
  });
});

test('rejects invalid categories, severity, coordinates, text, and photos', async () => {
  await withServer(async (base) => {
    const invalidCases = [
      { category: 'Unknown' },
      { severity: 'Extreme' },
      { description: 'x'.repeat(501) },
      { landmark: 'x'.repeat(121) },
      { lat: 91 },
      { lat: 10, lng: undefined },
      { language: 'fr-IN' },
      { photo: 'data:image/png;base64,AAAA' },
      { photo: 'data:image/jpeg;base64,not base64!' },
    ];

    for (const overrides of invalidCases) {
      const { response } = await postComplaint(base, overrides);
      assert.equal(response.status, 400, JSON.stringify(overrides));
    }
  });
});

test('admin authentication, update, and public note work', async () => {
  await withServer(async (base) => {
    const unauthorized = await fetch(`${base}/api/admin/complaints`);
    assert.equal(unauthorized.status, 401);

    const created = await postComplaint(base);
    const headers = { 'x-admin-password': 'test-secret' };
    const adminResponse = await fetch(`${base}/api/admin/complaints`, { headers });
    assert.equal(adminResponse.status, 200);
    const adminData = await adminResponse.json();
    assert.equal(adminData.complaints.length, 1);
    assert.equal(adminData.complaints[0].lat, 28.6139);

    const patch = await fetch(`${base}/api/admin/complaints/${created.data.id}`, {
      method: 'PATCH',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'Resolved', adminNote: 'Road repaired by ward team.' }),
    });
    assert.equal(patch.status, 200);

    const publicData = await (await fetch(`${base}/api/complaints/${created.data.id}`)).json();
    assert.equal(publicData.status, 'Resolved');
    assert.equal(publicData.adminNote, 'Road repaired by ward team.');
  });
});

test('duplicate check uses category, 100 meters, and seven days', async () => {
  const oldDate = new Date(FIXED_NOW - 8 * 24 * 60 * 60 * 1000).toISOString();
  const seed = [
    {
      id: 'SS-2026-000001', category: 'Pothole', severity: 'High', landmark: 'Sector 12',
      description: 'pothole', lat: 28.6139, lng: 77.209, language: 'en-IN', photo: '',
      status: 'Pending', adminNote: '', createdAt: new Date(FIXED_NOW).toISOString(),
      updatedAt: new Date(FIXED_NOW).toISOString(),
    },
    {
      id: 'SS-2026-000002', category: 'Pothole', severity: 'High', landmark: 'Old spot',
      description: 'old pothole', lat: 28.6139, lng: 77.209, language: 'en-IN', photo: '',
      status: 'Pending', adminNote: '', createdAt: oldDate, updatedAt: oldDate,
    },
  ];

  await withServer(async (base) => {
    const near = await fetch(
      `${base}/api/complaints/duplicate-check?category=Pothole&lat=28.61395&lng=77.209`,
    );
    assert.deepEqual(await near.json(), { duplicate: true });

    const otherCategory = await fetch(
      `${base}/api/complaints/duplicate-check?category=Garbage&lat=28.6139&lng=77.209`,
    );
    assert.deepEqual(await otherCategory.json(), { duplicate: false });

    const far = await fetch(
      `${base}/api/complaints/duplicate-check?category=Pothole&lat=28.7139&lng=77.209`,
    );
    assert.deepEqual(await far.json(), { duplicate: false });

    const invalid = await fetch(`${base}/api/complaints/duplicate-check?category=Pothole`);
    assert.equal(invalid.status, 400);
  }, seed);
});

test('rate limits complaints to ten per IP per hour', async () => {
  await withServer(async (base) => {
    for (let index = 0; index < 10; index += 1) {
      const { response } = await postComplaint(base, { description: `Pothole report ${index}` });
      assert.equal(response.status, 201);
    }
    const { response } = await postComplaint(base, { description: 'One too many' });
    assert.equal(response.status, 429);
    assert.ok(Number(response.headers.get('retry-after')) > 0);
  });
});

test('haversine distance is accurate at the duplicate boundary', () => {
  const distance = haversineMeters(28.6139, 77.209, 28.6148, 77.209);
  assert.ok(distance > 99 && distance < 101, `distance was ${distance}`);
});

test('store writes atomically without leaving temporary files', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sadak-store-test-'));
  try {
    const file = path.join(directory, 'complaints.json');
    const store = createStore(file);
    store.saveAll([{ id: 'SS-2026-000001' }]);
    assert.deepEqual(store.getAll(), [{ id: 'SS-2026-000001' }]);
    assert.deepEqual(fs.readdirSync(directory), ['complaints.json']);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
