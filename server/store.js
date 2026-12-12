'use strict';

const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_DATA_FILE = process.env.DATA_FILE || path.join(__dirname, '..', 'data', 'complaints.json');
const MAX_EVENTS = 50000;

/**
 * File-backed store. Complaints live in one JSON document held in memory and
 * rewritten atomically on every change; photos are separate files (never
 * base64 inside the JSON, which made every request re-read megabytes).
 * Node runs this on one thread and every mutation is synchronous, so
 * `update()` cannot interleave with another request.
 */
function createStore(filePath = DEFAULT_DATA_FILE) {
  const directory = path.dirname(filePath);
  const photoDir = path.join(directory, 'photos');
  const eventsFile = path.join(directory, 'events.jsonl');
  const signalsFile = path.join(directory, 'signals.jsonl');
  const alertsFile = path.join(directory, 'alerts.json');
  fs.mkdirSync(photoDir, { recursive: true });

  function writeAtomically(targetPath, value) {
    const temporaryPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
    try {
      fs.writeFileSync(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
      fs.renameSync(temporaryPath, targetPath);
    } finally {
      if (fs.existsSync(temporaryPath)) fs.unlinkSync(temporaryPath);
    }
  }

  if (!fs.existsSync(filePath)) writeAtomically(filePath, []);

  // Fail clearly instead of silently replacing damaged complaint data.
  let complaints = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  if (!Array.isArray(complaints)) throw new Error('Complaint data must be a JSON array.');

  function photoPath(id) {
    if (!/^SS-\d{4}-\d{6}$/.test(id)) throw new Error('Invalid complaint id.');
    return path.join(photoDir, `${id}.jpg`);
  }

  // One-time migration: early versions embedded the photo as a data URL.
  let migrated = false;
  complaints.forEach((complaint) => {
    if (typeof complaint.photo === 'string' && complaint.photo.startsWith('data:image/jpeg;base64,')) {
      fs.writeFileSync(photoPath(complaint.id), Buffer.from(complaint.photo.split(',')[1], 'base64'));
      complaint.hasPhoto = true;
      delete complaint.photo;
      migrated = true;
    } else if ('photo' in complaint) {
      delete complaint.photo;
      migrated = true;
    }
  });
  if (migrated) writeAtomically(filePath, complaints);

  let events = [];
  if (fs.existsSync(eventsFile)) {
    events = fs
      .readFileSync(eventsFile, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        try { return JSON.parse(line); } catch (error) { return null; }
      })
      .filter(Boolean)
      .slice(-MAX_EVENTS);
  }

  function readLines(file, limit) {
    if (!fs.existsSync(file)) return [];
    return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => {
      try { return JSON.parse(line); } catch (error) { return null; }
    }).filter(Boolean).slice(-limit);
  }
  let signals = readLines(signalsFile, 20000);

  const clone = (value) => structuredClone(value);

  // Safety alerts (SOS / crash). Small and mutable, so held in memory and rewritten atomically.
  let alerts = [];
  if (fs.existsSync(alertsFile)) {
    try { alerts = JSON.parse(fs.readFileSync(alertsFile, 'utf8')); } catch (error) { throw new Error('alerts.json is damaged; fix or remove it.'); }
    if (!Array.isArray(alerts)) throw new Error('alerts.json must be a JSON array.');
  }

  return {
    directory,
    filePath,
    photoDir,

    getAll() {
      return clone(complaints);
    },

    getById(id) {
      const found = complaints.find((complaint) => complaint.id === id);
      return found ? clone(found) : null;
    },

    /** Find by exact id, or by the six-digit serial a citizen read out loud (newest wins). */
    find(ref) {
      const exact = this.getById(ref.id || '');
      if (exact) return exact;
      if (!ref.serial) return null;
      const matches = complaints.filter((complaint) => complaint.id.endsWith(`-${ref.serial}`));
      if (!matches.length) return null;
      matches.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
      return clone(matches[0]);
    },

    saveAll(next) {
      if (!Array.isArray(next)) throw new Error('Complaints must be an array.');
      writeAtomically(filePath, next);
      complaints = clone(next);
    },

    insert(complaint) {
      const next = [...complaints, clone(complaint)];
      writeAtomically(filePath, next);
      complaints = next;
      return clone(complaint);
    },

    /** Apply `mutate(draft)` to one complaint and persist. Returns the updated copy or null. */
    update(id, mutate) {
      const index = complaints.findIndex((complaint) => complaint.id === id);
      if (index === -1) return null;
      const draft = clone(complaints[index]);
      mutate(draft);
      const next = [...complaints];
      next[index] = draft;
      writeAtomically(filePath, next);
      complaints = next;
      return clone(draft);
    },

    savePhoto(id, buffer) {
      fs.writeFileSync(photoPath(id), buffer);
    },

    readPhoto(id) {
      const target = photoPath(id);
      return fs.existsSync(target) ? fs.readFileSync(target) : null;
    },

    addEvent(event) {
      events.push(event);
      if (events.length > MAX_EVENTS * 1.2) events = events.slice(-MAX_EVENTS);
      fs.appendFile(eventsFile, `${JSON.stringify(event)}\n`, () => {});
    },

    getEvents() {
      return clone(events);
    },

    /** Anonymous "I see a problem here" signals: category + rounded place + random install id. */
    addSignal(signal) {
      signals.push(signal);
      if (signals.length > 24000) signals = signals.slice(-20000);
      fs.appendFile(signalsFile, `${JSON.stringify(signal)}\n`, () => {});
    },

    getSignals() {
      return clone(signals);
    },

    // ---- safety alerts ----
    insertAlert(alert) {
      alerts = [...alerts, clone(alert)].slice(-2000);
      writeAtomically(alertsFile, alerts);
      return clone(alert);
    },

    getAlert(id) {
      const found = alerts.find((alert) => alert.id === id);
      return found ? clone(found) : null;
    },

    findAlert(predicate) {
      const found = alerts.find(predicate);
      return found ? clone(found) : null;
    },

    updateAlert(id, mutate) {
      const index = alerts.findIndex((alert) => alert.id === id);
      if (index === -1) return null;
      const draft = clone(alerts[index]);
      mutate(draft);
      const next = [...alerts];
      next[index] = draft;
      writeAtomically(alertsFile, next);
      alerts = next;
      return clone(draft);
    },

    getAlerts() {
      return clone(alerts);
    },
  };
}

const defaultStore = (() => {
  let instance;
  return {
    get() {
      if (!instance) instance = createStore();
      return instance;
    },
  };
})();

module.exports = {
  createStore,
  defaultStore,
};
