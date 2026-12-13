/* "My complaints": the numbers filed from this phone, so nobody has to remember
 * or write one down. The per-complaint token (kept only here) lets the reporter
 * reopen a complaint that was closed without being fixed. */
(function () {
  'use strict';

  const KEY = 'sadakSaathi:mine';
  const MAX = 50;

  function read() {
    try {
      const parsed = JSON.parse(localStorage.getItem(KEY) || '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch (error) {
      return [];
    }
  }

  function write(list) {
    try {
      localStorage.setItem(KEY, JSON.stringify(list.slice(0, MAX)));
    } catch (error) {
      // Storage full or blocked: the complaint is still filed; only the shortcut is lost.
    }
  }

  window.SadakMine = {
    list: read,
    add(entry) {
      const list = read().filter((item) => item.id !== entry.id);
      list.unshift({ ...entry, savedAt: new Date().toISOString() });
      write(list);
    },
    get(id) {
      return read().find((item) => item.id === id) || null;
    },
    /** Keep only entries this phone itself filed (they hold the secret token); used when someone signs out of a shared phone. */
    dropServerOnly() {
      write(read().filter((item) => item.token));
    },
    patch(id, fields) {
      write(read().map((item) => (item.id === id ? { ...item, ...fields } : item)));
    },
  };
})();
