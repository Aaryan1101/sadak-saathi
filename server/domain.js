'use strict';

/**
 * Pure complaint rules: statuses, department routing, SLA targets, priority and
 * the aggregate numbers behind the admin dashboard and the public impact page.
 * Nothing here touches the network or disk, so every rule is unit-testable.
 */

const STATUSES = ['Pending', 'In review', 'In progress', 'Resolved', 'Rejected', 'Reopened'];
const OPEN_STATUSES = ['Pending', 'In review', 'In progress', 'Reopened'];
const LANGUAGES = ['hi-IN', 'en-IN', 'mr-IN', 'gu-IN', 'bn-IN', 'ta-IN', 'te-IN', 'kn-IN', 'pa-IN', 'ml-IN'];

const DEPARTMENTS = {
  Pothole: 'Roads / Public Works',
  'Road damage': 'Roads / Public Works',
  Streetlight: 'Street Lighting / Electrical',
  'Water leakage': 'Water Supply',
  Garbage: 'Sanitation',
  'Drain / manhole': 'Drainage & Sewerage',
  'Footpath / encroachment': 'Enforcement / Town Planning',
  'Traffic signal / signage': 'Traffic Police / Engineering',
  'Electrical hazard': 'Electricity Distribution',
  'Water supply': 'Water Supply',
  'Public toilet': 'Sanitation',
  'Stray animals': 'Animal Control / Public Health',
  'Tree / park': 'Horticulture / Parks',
  'Pollution / noise': 'Environment / Pollution Control',
  Other: 'General Grievance Cell',
};

// Target days to repair. These are product targets used to flag overdue work;
// a city can change them to match its own citizen charter.
const SLA_DAYS = { Urgent: 2, High: 5, Normal: 10, Low: 15 };
const SEVERITY_WEIGHT = { Urgent: 40, High: 25, Normal: 10, Low: 3 };
const DAY_MS = 24 * 60 * 60 * 1000;

function departmentFor(category) {
  return DEPARTMENTS[category] || DEPARTMENTS.Other;
}

function isOpen(complaint) {
  return OPEN_STATUSES.includes(complaint.status);
}

function slaDueAt(complaint) {
  const days = SLA_DAYS[complaint.severity] || SLA_DAYS.Normal;
  // A reopened complaint gets a fresh clock from the moment it was reopened.
  const start = complaint.reopenedAt || complaint.createdAt;
  return new Date(Date.parse(start) + days * DAY_MS).toISOString();
}

function ageDays(complaint, nowMs) {
  const end = isOpen(complaint) ? nowMs : Date.parse(complaint.resolvedAt || complaint.updatedAt);
  return Math.max(0, (end - Date.parse(complaint.createdAt)) / DAY_MS);
}

function isOverdue(complaint, nowMs) {
  return isOpen(complaint) && Date.parse(slaDueAt(complaint)) < nowMs;
}

/** Higher number = look at it sooner. Supporters and age lift a report; reopened ones jump the queue. */
function priorityScore(complaint, nowMs) {
  const severity = SEVERITY_WEIGHT[complaint.severity] || SEVERITY_WEIGHT.Normal;
  const supporters = Math.min(complaint.supporters || 0, 20) * 3;
  const age = Math.min(ageDays(complaint, nowMs), 30) * 1.5;
  const reopened = complaint.status === 'Reopened' ? 15 : 0;
  return Math.round(severity + supporters + age + reopened);
}

function mapUrl(complaint) {
  if (typeof complaint.lat !== 'number' || typeof complaint.lng !== 'number') return '';
  return `https://www.openstreetmap.org/?mlat=${complaint.lat}&mlon=${complaint.lng}#map=19/${complaint.lat}/${complaint.lng}`;
}

function publicHistory(complaint) {
  return (complaint.history || []).map(({ at, status, note }) => ({ at, status, note: note || '' }));
}

/** What a citizen holding a complaint number may see. No coordinates, phone or photo. */
function publicComplaint(complaint, nowMs = Date.now()) {
  return {
    id: complaint.id,
    category: complaint.category,
    severity: complaint.severity,
    landmark: complaint.landmark,
    status: complaint.status,
    createdAt: complaint.createdAt,
    updatedAt: complaint.updatedAt,
    resolvedAt: complaint.resolvedAt || null,
    adminNote: complaint.adminNote || '',
    department: complaint.department || departmentFor(complaint.category),
    supporters: complaint.supporters || 0,
    hasPhoto: Boolean(complaint.hasPhoto),
    reference: (complaint.municipal && complaint.municipal.reference) || '',
    dueBy: slaDueAt(complaint),
    overdue: isOverdue(complaint, nowMs),
    verification: {
      confirmedFixed: complaint.confirmedFixed || 0,
      notFixed: complaint.disputes || 0,
    },
    history: publicHistory(complaint),
  };
}

/** Everything staff need, minus the secret that lets a reporter reopen their own complaint. */
function adminComplaint(complaint, nowMs = Date.now()) {
  const { tokenHash, photo, ...rest } = complaint;
  return {
    ...rest,
    hasPhoto: Boolean(complaint.hasPhoto || photo),
    department: complaint.department || departmentFor(complaint.category),
    mapUrl: mapUrl(complaint),
    dueBy: slaDueAt(complaint),
    overdue: isOverdue(complaint, nowMs),
    ageDays: Number(ageDays(complaint, nowMs).toFixed(1)),
    priority: priorityScore(complaint, nowMs),
  };
}

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function countBy(items, keyFn) {
  const counts = {};
  items.forEach((item) => {
    const key = keyFn(item);
    counts[key] = (counts[key] || 0) + 1;
  });
  return counts;
}

function round(value, digits = 1) {
  return value === null || value === undefined ? null : Number(value.toFixed(digits));
}

/**
 * The numbers that answer the real question: are roads getting fixed, and do
 * citizens agree? Used by the admin dashboard (full) and the impact page (public).
 */
function repairStats(complaints, nowMs) {
  const open = complaints.filter(isOpen);
  const resolved = complaints.filter((complaint) => complaint.status === 'Resolved' && complaint.resolvedAt);
  const daysToFix = resolved.map(
    (complaint) => (Date.parse(complaint.resolvedAt) - Date.parse(complaint.createdAt)) / DAY_MS,
  );
  const withinTarget = resolved.filter(
    (complaint) => Date.parse(complaint.resolvedAt) <= Date.parse(slaDueAt({ ...complaint, reopenedAt: undefined })),
  );
  const confirmed = complaints.reduce((sum, complaint) => sum + (complaint.confirmedFixed || 0), 0);
  const disputed = complaints.reduce((sum, complaint) => sum + (complaint.disputes || 0), 0);
  const reopened = complaints.filter((complaint) => (complaint.reopenCount || 0) > 0).length;

  return {
    total: complaints.length,
    open: open.length,
    resolved: resolved.length,
    rejected: complaints.filter((complaint) => complaint.status === 'Rejected').length,
    overdue: open.filter((complaint) => isOverdue(complaint, nowMs)).length,
    openOver14Days: open.filter((complaint) => ageDays(complaint, nowMs) > 14).length,
    medianDaysToFix: round(median(daysToFix)),
    resolvedWithinTargetPct: resolved.length ? Math.round((withinTarget.length / resolved.length) * 100) : null,
    citizenConfirmedFixed: confirmed,
    citizenSaysNotFixed: disputed,
    citizenConfirmationPct: confirmed + disputed ? Math.round((confirmed / (confirmed + disputed)) * 100) : null,
    reopened,
    supportersTotal: complaints.reduce((sum, complaint) => sum + (complaint.supporters || 0), 0),
  };
}

function publicStats(complaints, nowMs) {
  const stats = repairStats(complaints, nowMs);
  const byCategory = countBy(complaints, (complaint) => complaint.category);
  return {
    ...stats,
    byCategory,
    slaDays: SLA_DAYS,
    generatedAt: new Date(nowMs).toISOString(),
  };
}

/**
 * Funnel from anonymous client events, grouped by the per-attempt session id:
 * started speaking -> got a transcript -> reached confirm -> filed (or queued).
 */
function funnelStats(events) {
  const sessions = new Map();
  events.forEach((event) => {
    if (!event.sid) return;
    if (!sessions.has(event.sid)) sessions.set(event.sid, { lang: event.lang || 'unknown', provider: event.provider || 'unknown', names: new Set() });
    const session = sessions.get(event.sid);
    session.names.add(event.name);
    if (event.name === 'submit' || event.name === 'queued') session.ms = event.ms;
    if (event.name === 'voice_start' && event.lang) session.lang = event.lang;
    if (event.name === 'voice_start' && event.provider) session.provider = event.provider;
    if (event.name === 'text_fallback') session.fellBack = true;
    if (event.name === 'followup') session.followup = true;
    if (event.name === 'voice_error') session.voiceError = true;
  });

  function summarize(list) {
    const started = list.filter((session) => session.names.has('voice_start') || session.names.has('text_fallback'));
    const heard = started.filter((session) => session.names.has('voice_text') || session.names.has('text_fallback'));
    const confirmed = heard.filter((session) => session.names.has('confirm_view'));
    const filed = started.filter((session) => session.names.has('submit') || session.names.has('queued'));
    const times = filed.map((session) => session.ms).filter((ms) => typeof ms === 'number');
    return {
      started: started.length,
      transcribed: heard.length,
      reachedConfirm: confirmed.length,
      filed: filed.length,
      completionPct: started.length ? Math.round((filed.length / started.length) * 100) : null,
      typedFallbackPct: started.length ? Math.round((started.filter((s) => s.fellBack).length / started.length) * 100) : null,
      followUpPct: started.length ? Math.round((started.filter((s) => s.followup).length / started.length) * 100) : null,
      medianSecondsToFile: times.length ? round(median(times) / 1000) : null,
    };
  }

  const all = [...sessions.values()];
  const byLanguage = {};
  const byProvider = {};
  [...new Set(all.map((session) => session.lang))].forEach((lang) => {
    byLanguage[lang] = summarize(all.filter((session) => session.lang === lang));
  });
  [...new Set(all.map((session) => session.provider))].forEach((provider) => {
    byProvider[provider] = summarize(all.filter((session) => session.provider === provider));
  });
  return { overall: summarize(all), byLanguage, byProvider };
}

const SIGNAL_RADIUS_M = 100;
const SIGNAL_WINDOW_DAYS = 7;

function distanceMeters(lat1, lng1, lat2, lng2) {
  const rad = (d) => (d * Math.PI) / 180;
  const a = Math.sin(rad(lat2 - lat1) / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lng2 - lng1) / 2) ** 2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/** Distinct people (random install ids) who flagged this category near this point recently. */
/**
 * How many different people do these signals stand for? Device ids are free to make, so one
 * network (hashed `net`) counts for at most MAX_PER_NET people: carrier NAT can honestly put
 * a few neighbours behind one address, but one person cannot invent a crowd.
 */
const MAX_PER_NET = 2;
function countPeople(signals) {
  const byNet = new Map();
  let loose = 0;
  const seen = new Set();
  signals.forEach((signal) => {
    if (seen.has(signal.id)) return;
    seen.add(signal.id);
    if (!signal.net) { loose += 1; return; }
    byNet.set(signal.net, (byNet.get(signal.net) || 0) + 1);
  });
  let total = loose;
  byNet.forEach((count) => { total += Math.min(count, MAX_PER_NET); });
  return total;
}

function distinctReporters(signals, category, lat, lng, nowMs) {
  const cutoff = nowMs - SIGNAL_WINDOW_DAYS * DAY_MS;
  return countPeople(signals.filter((signal) => signal.category === category && signal.t >= cutoff
    && distanceMeters(lat, lng, signal.lat, signal.lng) <= SIGNAL_RADIUS_M));
}

/**
 * Crowd hotspots: places where at least `threshold` different people flagged the same kind of problem
 * within a week. `hasComplaint` tells staff whether a formal complaint already covers the spot.
 */
function hotspots(signals, complaints, nowMs, threshold) {
  const cutoff = nowMs - SIGNAL_WINDOW_DAYS * DAY_MS;
  const recent = signals.filter((signal) => signal.t >= cutoff && signal.kind !== 'sensor' && signal.kind !== 'pothole'); // sensing has its own lists
  const used = new Set();
  const spots = [];
  recent.forEach((seed, index) => {
    if (used.has(index)) return;
    const members = [];
    recent.forEach((other, otherIndex) => {
      if (other.category === seed.category && distanceMeters(seed.lat, seed.lng, other.lat, other.lng) <= SIGNAL_RADIUS_M) {
        members.push(otherIndex);
      }
    });
    const people = { size: countPeople(members.map((i) => recent[i])) };
    if (people.size < threshold) return;
    members.forEach((i) => used.add(i));
    const lat = members.reduce((sum, i) => sum + recent[i].lat, 0) / members.length;
    const lng = members.reduce((sum, i) => sum + recent[i].lng, 0) / members.length;
    const covering = complaints.find((complaint) => isOpen(complaint) && complaint.category === seed.category
      && typeof complaint.lat === 'number' && distanceMeters(lat, lng, complaint.lat, complaint.lng) <= SIGNAL_RADIUS_M);
    spots.push({
      category: seed.category,
      lat: Number(lat.toFixed(6)),
      lng: Number(lng.toFixed(6)),
      people: people.size,
      lastSignalAt: new Date(Math.max(...members.map((i) => recent[i].t))).toISOString(),
      complaintId: covering ? covering.id : null,
      hasComplaint: Boolean(covering),
    });
  });
  return spots.sort((a, b) => b.people - a.people);
}

const HAZARD_CATEGORIES = ['Pothole', 'Road damage', 'Drain / manhole', 'Electrical hazard', 'Tree / park'];
const SENSED = 'Road roughness';
const POTHOLE_SENSED = 'Pothole (sensed)';

/**
 * "Rough road here" places seen by phone motion sensors (kind 'sensor'). They are kept apart from
 * citizen flags: a speed breaker also feels like a bump, so sensing only drives driver warnings and
 * an admin list, and never files or escalates a complaint by itself.
 */
function sensedSpots(signals, nowMs, minPeople = 2) {
  const cutoff = nowMs - 30 * DAY_MS;
  const recent = signals.filter((signal) => signal.kind === 'sensor' && signal.category === SENSED && signal.t >= cutoff);
  const used = new Set();
  const spots = [];
  recent.forEach((seed, index) => {
    if (used.has(index)) return;
    const members = [];
    recent.forEach((other, otherIndex) => {
      if (!used.has(otherIndex) && distanceMeters(seed.lat, seed.lng, other.lat, other.lng) <= SIGNAL_RADIUS_M) members.push(otherIndex);
    });
    const people = countPeople(members.map((i) => recent[i]));
    if (people < minPeople) return;
    members.forEach((i) => used.add(i));
    const lat = members.reduce((sum, i) => sum + recent[i].lat, 0) / members.length;
    const lng = members.reduce((sum, i) => sum + recent[i].lng, 0) / members.length;
    const strength = Math.max(...members.map((i) => recent[i].strength || 1));
    spots.push({ lat: Number(lat.toFixed(5)), lng: Number(lng.toFixed(5)), people, strength, lastAt: new Date(Math.max(...members.map((i) => recent[i].t))).toISOString() });
  });
  return spots;
}

/** Known road problems near a point: open complaints plus well-confirmed sensed rough spots. */
function hazardsNear(lat, lng, radiusM, complaints, signals, nowMs) {
  const list = [];
  complaints.forEach((complaint) => {
    if (!isOpen(complaint) || !HAZARD_CATEGORIES.includes(complaint.category) || typeof complaint.lat !== 'number') return;
    const distance = distanceMeters(lat, lng, complaint.lat, complaint.lng);
    if (distance <= radiusM) list.push({ key: `c:${complaint.id}`, source: 'complaint', category: complaint.category, severity: complaint.severity, lat: complaint.lat, lng: complaint.lng, distance: Math.round(distance) });
  });
  sensedSpots(signals, nowMs).forEach((spot) => {
    const distance = distanceMeters(lat, lng, spot.lat, spot.lng);
    if (distance > radiusM) return;
    // A sensed spot already covered by an open complaint would just repeat the warning.
    const covered = list.some((item) => item.source === 'complaint' && distanceMeters(item.lat, item.lng, spot.lat, spot.lng) <= SIGNAL_RADIUS_M);
    if (!covered) list.push({ key: `s:${spot.lat},${spot.lng}`, source: 'sensed', category: SENSED, severity: spot.strength >= 3 ? 'High' : 'Normal', lat: spot.lat, lng: spot.lng, distance: Math.round(distance), people: spot.people });
  });
  return list.sort((a, b) => a.distance - b.distance).slice(0, 25);
}

module.exports = {
  HAZARD_CATEGORIES,
  SENSED,
  POTHOLE_SENSED,
  sensedSpots,
  hazardsNear,
  countPeople,
  MAX_PER_NET,
  distanceMeters,
  distinctReporters,
  hotspots,
  SIGNAL_RADIUS_M,
  STATUSES,
  OPEN_STATUSES,
  LANGUAGES,
  DEPARTMENTS,
  SLA_DAYS,
  DAY_MS,
  departmentFor,
  isOpen,
  slaDueAt,
  isOverdue,
  priorityScore,
  mapUrl,
  publicComplaint,
  adminComplaint,
  repairStats,
  publicStats,
  funnelStats,
  median,
  countBy,
};
