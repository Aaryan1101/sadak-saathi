'use strict';

const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_DATA_FILE = path.join(__dirname, '..', 'data', 'complaints.json');

function createStore(filePath = DEFAULT_DATA_FILE) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });

  if (!fs.existsSync(filePath)) {
    writeAtomically(filePath, []);
  }

  // Fail clearly instead of silently replacing damaged complaint data.
  const existing = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  if (!Array.isArray(existing)) {
    throw new Error('Complaint data must be a JSON array.');
  }

  function writeAtomically(targetPath, complaints) {
    const temporaryPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
    try {
      fs.writeFileSync(temporaryPath, `${JSON.stringify(complaints, null, 2)}\n`, 'utf8');
      fs.renameSync(temporaryPath, targetPath);
    } finally {
      if (fs.existsSync(temporaryPath)) fs.unlinkSync(temporaryPath);
    }
  }

  return {
    filePath,

    getAll() {
      return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    },

    getById(id) {
      return this.getAll().find((complaint) => complaint.id === id) || null;
    },

    saveAll(complaints) {
      if (!Array.isArray(complaints)) throw new Error('Complaints must be an array.');
      writeAtomically(filePath, complaints);
    },
  };
}

const defaultStore = createStore();

module.exports = {
  createStore,
  defaultStore,
};
