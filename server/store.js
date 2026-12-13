'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Node's built-in SQLite (stable enough since Node 22.13; prints one "experimental" notice we silence below).
const originalEmit = process.emitWarning;
process.emitWarning = (warning, ...rest) => {
  if (String(warning).includes('SQLite')) return;
  return originalEmit.call(process, warning, ...rest);
};
const { DatabaseSync } = require('node:sqlite');
process.emitWarning = originalEmit;

const DEFAULT_DATA_FILE = process.env.DATA_FILE || path.join(__dirname, '..', 'data', 'complaints.json');
const MAX_EVENTS = 50000;
const MAX_SIGNALS = 20000;
const MAX_ALERTS = 2000;

/**
 * SQLite-backed store: one file, `sadak-saathi.db`, beside the (legacy) complaints.json path.
 *
 *   complaints, alerts, users : one row per record, the record itself kept as JSON in `body`
 *   signals, events           : append-only logs, trimmed to the newest MAX_* rows
 *   photos                    : the JPEG bytes
 *
 * Every write is its own transaction, so a crash can never leave half a change. WAL mode lets reads
 * proceed while a write is happening. The public interface is the one the JSON-file store had.
 * On first start any complaints.json / alerts.json / users.json / signals.jsonl / events.jsonl / photos/
 * found beside the database are imported once, so existing data is not lost.
 */
function createStore(filePath = DEFAULT_DATA_FILE) {
  const directory = path.dirname(filePath);
  fs.mkdirSync(directory, { recursive: true });
  const dbPath = path.join(directory, 'sadak-saathi.db');
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    CREATE TABLE IF NOT EXISTS complaints (id TEXT PRIMARY KEY, body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS alerts (id TEXT PRIMARY KEY, body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS signals (seq INTEGER PRIMARY KEY AUTOINCREMENT, body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY AUTOINCREMENT, body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS photos (id TEXT PRIMARY KEY, data BLOB NOT NULL);
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);

  const clone = (value) => structuredClone(value);
  const q = (sql) => db.prepare(sql);
  const parse = (row) => JSON.parse(row.body);
  const idOk = (id) => /^SS-\d{4}-\d{6}$/.test(id);

  /** Run `work` as one transaction. */
  function transaction(work) {
    db.exec('BEGIN IMMEDIATE');
    try { const result = work(); db.exec('COMMIT'); return result; } catch (error) { db.exec('ROLLBACK'); throw error; }
  }

  // ---- one-time import of the old JSON files ----------------------------------------------
  function readLines(file) {
    if (!fs.existsSync(file)) return [];
    return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => { try { return JSON.parse(line); } catch (error) { return null; } }).filter(Boolean);
  }
  function readArray(file) {
    if (!fs.existsSync(file)) return [];
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(value)) throw new Error(`${path.basename(file)} must be a JSON array.`);
    return value;
  }
  const imported = q('SELECT value FROM meta WHERE key = ?').get('imported');
  if (!imported) {
    transaction(() => {
      const photoDir = path.join(directory, 'photos');
      readArray(filePath).forEach((complaint) => {
        const inline = typeof complaint.photo === 'string' && complaint.photo.startsWith('data:image/jpeg;base64,');
        if (inline) q('INSERT OR REPLACE INTO photos (id, data) VALUES (?, ?)').run(complaint.id, Buffer.from(complaint.photo.split(',')[1], 'base64'));
        if ('photo' in complaint) { if (inline) complaint.hasPhoto = true; delete complaint.photo; }
        q('INSERT OR REPLACE INTO complaints (id, body) VALUES (?, ?)').run(complaint.id, JSON.stringify(complaint));
      });
      if (fs.existsSync(photoDir)) {
        fs.readdirSync(photoDir).filter((name) => /^SS-\d{4}-\d{6}\.jpg$/.test(name)).forEach((name) => {
          q('INSERT OR IGNORE INTO photos (id, data) VALUES (?, ?)').run(name.slice(0, -4), fs.readFileSync(path.join(photoDir, name)));
        });
      }
      readArray(path.join(directory, 'alerts.json')).forEach((alert) => q('INSERT OR REPLACE INTO alerts (id, body) VALUES (?, ?)').run(alert.id, JSON.stringify(alert)));
      readArray(path.join(directory, 'users.json')).forEach((user) => q('INSERT OR REPLACE INTO users (id, body) VALUES (?, ?)').run(user.id, JSON.stringify(user)));
      readLines(path.join(directory, 'signals.jsonl')).slice(-MAX_SIGNALS).forEach((signal) => q('INSERT INTO signals (body) VALUES (?)').run(JSON.stringify(signal)));
      readLines(path.join(directory, 'events.jsonl')).slice(-MAX_EVENTS).forEach((event) => q('INSERT INTO events (body) VALUES (?)').run(JSON.stringify(event)));
      q('INSERT INTO meta (key, value) VALUES (?, ?)').run('imported', new Date().toISOString());
    });
  }

  function saveComplaint(complaint) {
    q('INSERT OR REPLACE INTO complaints (id, body) VALUES (?, ?)').run(complaint.id, JSON.stringify(complaint));
  }

  return {
    directory,
    filePath,
    dbPath,
    db,
    transaction,

    getAll() {
      return q('SELECT body FROM complaints ORDER BY rowid').all().map(parse);
    },

    getById(id) {
      const row = q('SELECT body FROM complaints WHERE id = ?').get(String(id));
      return row ? parse(row) : null;
    },

    /** Find by exact id, or by the six-digit serial a citizen read out loud (newest wins). */
    find(ref) {
      const exact = this.getById(ref.id || '');
      if (exact) return exact;
      if (!ref.serial || !/^\d{6}$/.test(ref.serial)) return null;
      const matches = q('SELECT body FROM complaints WHERE id LIKE ?').all(`SS-____-${ref.serial}`).map(parse);
      if (!matches.length) return null;
      matches.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
      return matches[0];
    },

    saveAll(next) {
      if (!Array.isArray(next)) throw new Error('Complaints must be an array.');
      transaction(() => {
        q('DELETE FROM complaints').run();
        next.forEach(saveComplaint);
      });
    },

    insert(complaint) {
      saveComplaint(complaint);
      return clone(complaint);
    },

    /** Apply `mutate(draft)` to one complaint and persist, atomically. Returns the updated copy or null. */
    update(id, mutate) {
      return transaction(() => {
        const row = q('SELECT body FROM complaints WHERE id = ?').get(String(id));
        if (!row) return null;
        const draft = parse(row);
        mutate(draft);
        q('UPDATE complaints SET body = ? WHERE id = ?').run(JSON.stringify(draft), String(id));
        return draft;
      });
    },

    savePhoto(id, buffer) {
      if (!idOk(id)) throw new Error('Invalid complaint id.');
      q('INSERT OR REPLACE INTO photos (id, data) VALUES (?, ?)').run(id, buffer);
    },

    readPhoto(id) {
      if (!idOk(id)) throw new Error('Invalid complaint id.');
      const row = q('SELECT data FROM photos WHERE id = ?').get(id);
      return row ? Buffer.from(row.data) : null;
    },

    addEvent(event) {
      q('INSERT INTO events (body) VALUES (?)').run(JSON.stringify(event));
      const count = q('SELECT COUNT(*) AS n FROM events').get().n;
      if (count > MAX_EVENTS * 1.2) q('DELETE FROM events WHERE seq <= (SELECT seq FROM events ORDER BY seq DESC LIMIT 1 OFFSET ?)').run(MAX_EVENTS);
    },

    getEvents() {
      return q('SELECT body FROM events ORDER BY seq').all().map(parse);
    },

    /** Anonymous "I see a problem here" signals: category + rounded place + random install id. */
    addSignal(signal) {
      q('INSERT INTO signals (body) VALUES (?)').run(JSON.stringify(signal));
      const count = q('SELECT COUNT(*) AS n FROM signals').get().n;
      if (count > MAX_SIGNALS * 1.2) q('DELETE FROM signals WHERE seq <= (SELECT seq FROM signals ORDER BY seq DESC LIMIT 1 OFFSET ?)').run(MAX_SIGNALS);
    },

    getSignals() {
      return q('SELECT body FROM signals ORDER BY seq').all().map(parse);
    },

    // ---- safety alerts ----
    insertAlert(alert) {
      transaction(() => {
        q('INSERT OR REPLACE INTO alerts (id, body) VALUES (?, ?)').run(alert.id, JSON.stringify(alert));
        q('DELETE FROM alerts WHERE rowid <= (SELECT rowid FROM alerts ORDER BY rowid DESC LIMIT 1 OFFSET ?)').run(MAX_ALERTS);
      });
      return clone(alert);
    },

    getAlert(id) {
      const row = q('SELECT body FROM alerts WHERE id = ?').get(String(id));
      return row ? parse(row) : null;
    },

    findAlert(predicate) {
      const found = this.getAlerts().find(predicate);
      return found || null;
    },

    updateAlert(id, mutate) {
      return transaction(() => {
        const row = q('SELECT body FROM alerts WHERE id = ?').get(String(id));
        if (!row) return null;
        const draft = parse(row);
        mutate(draft);
        q('UPDATE alerts SET body = ? WHERE id = ?').run(JSON.stringify(draft), String(id));
        return draft;
      });
    },

    getAlerts() {
      return q('SELECT body FROM alerts ORDER BY rowid').all().map(parse);
    },

    // ---- citizen accounts (used by server/accounts.js) ----
    getUsers() {
      return q('SELECT body FROM users ORDER BY rowid').all().map(parse);
    },

    replaceUsers(users) {
      transaction(() => {
        q('DELETE FROM users').run();
        users.forEach((user) => q('INSERT INTO users (id, body) VALUES (?, ?)').run(user.id, JSON.stringify(user)));
      });
    },

    close() { db.close(); },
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
