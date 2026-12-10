'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { createApp } = require('../server');
const { createStore } = require('../server/store');

const FIXED_NOW = Date.parse('2026-11-30T10:00:00.000Z');
// Smallest valid JPEG header + padding; enough for magic-byte validation.
const TINY_JPEG = `data:image/jpeg;base64,${Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32)]).toString('base64')}`;

async function withServer(run, seed = [], options = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sadak-saathi-test-'));
  const store = createStore(path.join(directory, 'complaints.json'));
  if (seed.length) store.saveAll(seed);
  const clock = { now: FIXED_NOW };
  const app = createApp({
    store,
    adminPassword: 'test-secret',
    wisprFlowApiKey: '',
    municipalWebhookUrl: '',
    now: () => clock.now,
    ...options,
  });
  app.set('trust proxy', true); // lets a test play several different networks via x-forwarded-for
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const api = async (url, { method = 'GET', body, headers = {}, raw } = {}) => {
    const response = await fetch(`${base}${url}`, {
      method,
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: raw !== undefined ? raw : body ? JSON.stringify(body) : undefined,
    });
    const type = response.headers.get('content-type') || '';
    const data = type.includes('json') ? await response.json() : await response.text();
    return { status: response.status, data, response };
  };

  try {
    await run({ base, store, api, clock, app });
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
    language: 'hi-IN',
    ...overrides,
  };
}

function seedComplaint(overrides = {}) {
  const createdAt = '2026-11-20T10:00:00.000Z';
  return {
    id: 'SS-2026-000001',
    category: 'Pothole',
    severity: 'High',
    landmark: 'Sector 12',
    description: 'Gaddha hai',
    lat: 28.6139,
    lng: 77.209,
    language: 'hi-IN',
    hasPhoto: false,
    department: 'Roads / Public Works',
    status: 'Pending',
    adminNote: '',
    supporters: 0,
    confirmedFixed: 0,
    disputes: 0,
    reopenCount: 0,
    municipal: { sync: 'not_configured', attempts: 0, reference: '' },
    history: [{ at: createdAt, status: 'Pending', note: 'Complaint received.', by: 'citizen' }],
    createdAt,
    updatedAt: createdAt,
    ...overrides,
  };
}

const fromNetwork = (deviceId) => ({ 'x-forwarded-for': `10.0.0.${Number(String(deviceId).slice(-4))}` });

module.exports = {
  fromNetwork, withServer, validComplaint, seedComplaint, FIXED_NOW, TINY_JPEG };
