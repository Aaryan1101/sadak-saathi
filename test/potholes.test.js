'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { withServer } = require('./helpers');
const { createRoadCheck } = require('../server/roads');

const fromNetwork = (device) => ({ 'x-forwarded-for': `198.51.100.${(device.charCodeAt(device.length - 1) % 200) + 1}` });
const event = (api, device, body = {}) => api('/api/road-events', {
  method: 'POST', headers: fromNetwork(device),
  body: { deviceId: device, lat: 28.6139, lng: 77.209, speedKmh: 40, strength: 2, pothole: true, dipG: 0.6, reboundG: 1.8, ...body },
});
const settle = () => new Promise((resolve) => setTimeout(resolve, 60));
const roadState = (state) => ({ check: async () => state, enabled: true });

test('one phone is a rumour: a sensed pothole is not filed until enough phones agree', async () => {
  await withServer(async ({ api, store }) => {
    assert.equal((await event(api, 'device-aaaa-0001')).data.counted, true);
    assert.equal((await event(api, 'device-aaaa-0001')).data.counted, false, 'the same phone over the same pothole is counted once');
    await settle();
    assert.equal(store.getAll().length, 0);
    await event(api, 'device-bbbb-0002');
    await settle();
    assert.equal(store.getAll().length, 0, 'two phones are still below the bar of three');
    await event(api, 'device-cccc-0003');
    await settle();
    const filed = store.getAll();
    assert.equal(filed.length, 1);
    assert.equal(filed[0].category, 'Pothole');
    assert.equal(filed[0].source, 'sensor');
    assert.ok(filed[0].reports >= 3);
    await event(api, 'device-dddd-0004');
    await settle();
    assert.equal(store.getAll().length, 1, 'a spot with an open complaint is not filed again');
  }, [], { roadCheck: roadState('road') });
});

test('a pothole off the road (building, park) or beside a mapped speed breaker is never filed', async () => {
  for (const state of ['offroad', 'calming']) {
    await withServer(async ({ api, store }) => {
      for (const device of ['device-aaaa-0001', 'device-bbbb-0002', 'device-cccc-0003']) await event(api, device);
      await settle();
      assert.equal(store.getAll().length, 0, state);
    }, [], { roadCheck: roadState(state) });
  }
});

test('when OpenStreetMap cannot be reached nothing is guessed, except for the single-phone demo setting', async () => {
  await withServer(async ({ api, store }) => {
    for (const device of ['device-aaaa-0001', 'device-bbbb-0002', 'device-cccc-0003']) await event(api, device);
    await settle();
    assert.equal(store.getAll().length, 0);
    await event(api, 'device-eeee-0005', { lat: 28.7, demo: true });
    await settle();
    assert.equal(store.getAll().length, 1, 'demo mode files from one phone');
  }, [], { roadCheck: roadState('unknown') });
  await withServer(async ({ api, store }) => {
    await event(api, 'device-eeee-0005', { demo: true });
    await settle();
    assert.equal(store.getAll().length, 0, 'demo still obeys a negative road check');
  }, [], { roadCheck: roadState('offroad') });
});

test('pothole events are kept apart from rough-road sensing and citizen hotspots, and bad input is ignored', async () => {
  await withServer(async ({ api }) => {
    assert.equal((await event(api, 'device-aaaa-0001', { speedKmh: 120 })).data.counted, false);
    assert.equal((await event(api, 'device-aaaa-0001', { speedKmh: 5 })).data.counted, false);
    assert.equal((await event(api, 'bad')).status, 400);
    await event(api, 'device-aaaa-0001');
    await event(api, 'device-bbbb-0002');
    assert.equal((await api('/api/hazards?lat=28.6139&lng=77.209')).data.hazards.length, 0, 'pothole signals alone are not a warning');
    assert.equal((await api('/api/admin/hotspots', { headers: { 'x-admin-password': 'test-secret' } })).data.hotspots.length, 0);
  }, [], { roadCheck: roadState('road') });
});

test('the OpenStreetMap check reads the answer, caches it, and says unknown when offline', async () => {
  let calls = 0;
  const reply = (elements) => async () => { calls += 1; return { ok: true, json: async () => ({ elements }) }; };
  const clock = { t: 0 };
  const road = createRoadCheck({ fetchImpl: reply([{ tags: { highway: 'residential' } }]), now: () => clock.t, enabled: true });
  assert.equal(await road.check(28.6139, 77.209), 'road');
  assert.equal(await road.check(28.61391, 77.20901), 'road');
  assert.equal(calls, 1, 'nearby points share one lookup');
  assert.equal(await createRoadCheck({ fetchImpl: reply([{ tags: { highway: 'footway' } }]), enabled: true }).check(28.6, 77.2), 'offroad', 'footpaths are not roads');
  assert.equal(await createRoadCheck({ fetchImpl: reply([]), enabled: true }).check(28.6, 77.2), 'offroad');
  assert.equal(await createRoadCheck({ fetchImpl: reply([{ tags: { highway: 'primary' } }, { tags: { traffic_calming: 'hump' } }]), enabled: true }).check(28.6, 77.2), 'calming');
  assert.equal(await createRoadCheck({ fetchImpl: async () => { throw new Error('offline'); }, enabled: true }).check(28.6, 77.2), 'unknown');
  assert.equal(await createRoadCheck({ fetchImpl: async () => ({ ok: false }), enabled: true }).check(28.6, 77.2), 'unknown');
  assert.equal(await createRoadCheck({ enabled: false }).check(28.6, 77.2), 'road', 'ROAD_CHECK=off skips the lookup');
});
