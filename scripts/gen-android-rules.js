#!/usr/bin/env node
'use strict';

/**
 * Writes android/app/src/main/assets/listen-rules.tsv from shared/parser.js.
 * The native listener (TriggerMatcher.java) reads it, so it understands exactly the words the
 * server-side parser does. `--check` exits 1 when the committed file is out of date.
 *
 * Line format (tab separated):  KIND <TAB> A <TAB> B
 *   C  category  keyword   strong category keywords, in the parser's rule order
 *   S  severity  keyword   severity keywords, in the parser's rule order
 *   A/B/K  -     word      negation-after / negation-before / clause-break words
 */
const fs = require('node:fs');
const path = require('node:path');
const { RULES } = require('../shared/parser');

const OUT = path.join(__dirname, '..', 'android', 'app', 'src', 'main', 'assets', 'listen-rules.tsv');

function build() {
  const strong = new Set(RULES.STRONG);
  const lines = [];
  for (const rule of RULES.CATEGORY_RULES) {
    for (const keyword of rule.keywords) if (strong.has(keyword)) lines.push(`C\t${rule.category}\t${keyword}`);
  }
  for (const rule of RULES.SEVERITY_RULES) {
    for (const keyword of rule.keywords) lines.push(`S\t${rule.severity}\t${keyword}`);
  }
  RULES.NEGATE_AFTER_WORDS.forEach((word) => lines.push(`A\t-\t${word}`));
  RULES.NEGATE_BEFORE_WORDS.forEach((word) => lines.push(`B\t-\t${word}`));
  RULES.CLAUSE_BREAK_WORDS.forEach((word) => lines.push(`K\t-\t${word}`));
  return `${lines.join('\n')}\n`;
}

if (require.main === module) {
  const text = build();
  if (process.argv.includes('--check')) {
    const current = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
    if (current !== text) { console.error('listen-rules.tsv is out of date: run `npm run android:rules`.'); process.exit(1); }
    console.log('listen-rules.tsv is up to date.');
  } else {
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, text);
    console.log(`Wrote ${OUT} (${text.split('\n').length - 1} rules).`);
  }
}

module.exports = { build, OUT };
