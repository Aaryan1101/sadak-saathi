'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { build, OUT } = require('../scripts/gen-android-rules');

test('the Android listener rules are generated from the parser and are not stale', () => {
  assert.equal(fs.readFileSync(OUT, 'utf8'), build(), 'run `npm run android:rules` and commit the result');
});

test('the Java matcher agrees with the JavaScript parser on every golden phrase', { skip: spawnSync('javac', ['-version']).error ? 'javac not installed' : false }, () => {
  const run = spawnSync('sh', [path.join(__dirname, '..', 'scripts', 'test-android-matcher.sh')], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /(\d+)\/\1 golden cases agree/);
});
