'use strict';

/**
 * "Is this point on a road a car can drive on, and is it away from a known speed breaker?"
 * Answered from OpenStreetMap through the Overpass API. Results: 'road', 'offroad' (a building, park, footpath,
 * open ground), 'calming' (a mapped speed breaker / hump / table nearby) or 'unknown' (OpenStreetMap could not be reached).
 *
 * Only a rounded coordinate is sent: no device id, no account, nothing about the person.
 * 'unknown' is never cached for long, so the next report retries.
 */
const DRIVABLE = 'motorway|trunk|primary|secondary|tertiary|unclassified|residential|service|living_street|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link';
const DAY = 24 * 60 * 60 * 1000;

function createRoadCheck({
  url = process.env.OVERPASS_URL || 'https://overpass-api.de/api/interpreter',
  fetchImpl = globalThis.fetch,
  now = Date.now,
  enabled = process.env.ROAD_CHECK !== 'off',
  roadRadius = 20,
  calmingRadius = 30,
  timeoutMs = 9000,
} = {}) {
  const cache = new Map();

  function classify(elements) {
    const tags = elements.map((element) => element.tags || {});
    if (tags.some((tag) => tag.traffic_calming)) return 'calming';
    if (tags.some((tag) => tag.highway && new RegExp(`^(${DRIVABLE})$`).test(tag.highway))) return 'road';
    return 'offroad';
  }

  async function check(lat, lng) {
    if (!enabled) return 'road';
    const key = `${lat.toFixed(4)},${lng.toFixed(4)}`;
    const hit = cache.get(key);
    if (hit && hit.until > now()) return hit.state;
    const query = `[out:json][timeout:8];(way(around:${roadRadius},${lat.toFixed(5)},${lng.toFixed(5)})["highway"~"^(${DRIVABLE})$"];`
      + `node(around:${calmingRadius},${lat.toFixed(5)},${lng.toFixed(5)})["traffic_calming"];way(around:${calmingRadius},${lat.toFixed(5)},${lng.toFixed(5)})["traffic_calming"];);out tags 30;`;
    let state = 'unknown';
    try {
      const response = await fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'sadak-saathi-roadcheck' },
        body: `data=${encodeURIComponent(query)}`,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (response.ok) {
        const data = await response.json();
        if (Array.isArray(data.elements)) state = classify(data.elements);
      }
    } catch (error) { state = 'unknown'; }
    cache.set(key, { state, until: now() + (state === 'unknown' ? 2 * 60 * 1000 : DAY) });
    if (cache.size > 5000) cache.delete(cache.keys().next().value);
    return state;
  }

  return { check, enabled };
}

module.exports = { createRoadCheck };
