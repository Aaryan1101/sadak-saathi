#!/usr/bin/env node
'use strict';
// Golden cases for the Java matcher: what the JavaScript parser (strict mode) says for each phrase.
const fs = require('node:fs');
const path = require('node:path');
const { parseComplaint } = require('../shared/parser');

const phrases = require('./android-phrases.json');
const lines = phrases.map((text) => {
  const parsed = parseComplaint(text, { strict: true });
  const words = text.trim().split(/\s+/u).length;
  const hit = parsed.categoryFound && words >= 2;
  return `${text}\t${hit ? parsed.category : '-'}\t${hit ? parsed.severity : '-'}`;
});
const out = process.argv[2] || path.join(__dirname, '..', 'android', 'test', 'golden.tsv');
fs.writeFileSync(out, `${lines.join('\n')}\n`);
console.log(`Wrote ${lines.length} golden cases to ${out}`);
