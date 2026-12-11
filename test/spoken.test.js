'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spokenDigits, extractComplaintRef, intent } = require('../shared/spoken');

test('spoken digits: English, Hinglish, Devanagari numerals and words', () => {
  assert.equal(spokenDigits('zero zero four two one seven'), '004217');
  assert.equal(spokenDigits('shunya shunya char do ek saat'), '004217');
  assert.equal(spokenDigits('०० ४२ १७'), '004217');
  assert.equal(spokenDigits('शून्य शून्य चार दो एक सात'), '004217');
  assert.equal(spokenDigits('double zero four two one seven'), '004217');
  assert.equal(spokenDigits('triple five'), '555');
  assert.equal(spokenDigits('hello there'), '');
});

test('complaint reference: full number, spoken number, or last six digits', () => {
  assert.deepEqual(extractComplaintRef('SS-2026-004217'), { id: 'SS-2026-004217', serial: '004217' });
  assert.deepEqual(extractComplaintRef('ss 2026 004217'), { id: 'SS-2026-004217', serial: '004217' });
  assert.deepEqual(extractComplaintRef('ess ess 2026 zero zero four two one seven'), { id: 'SS-2026-004217', serial: '004217' });
  assert.deepEqual(extractComplaintRef('004217'), { serial: '004217' });
  assert.deepEqual(extractComplaintRef('mera number hai zero zero chaar do ek saat'), { serial: '004217' });
  assert.equal(extractComplaintRef('12345'), null);
  assert.equal(extractComplaintRef('no number here'), null);
  assert.equal(extractComplaintRef(''), null);
});

test('intent: yes / no / skip / repeat across Hindi, Hinglish and English', () => {
  ['haan', 'yes', 'bhej do', 'theek hai', 'ठीक है', 'हाँ', 'Yes, send it', 'sahi hai'].forEach((text) => assert.equal(intent(text), 'yes', text));
  ['nahi', 'no', 'galat hai', 'नहीं', 'mat bhejo', 'badlo'].forEach((text) => assert.equal(intent(text), 'no', text));
  ['skip', 'pata nahi', 'chhodo', 'पता नहीं'].forEach((text) => assert.equal(intent(text), 'skip', text));
  assert.equal(intent('phir se'), 'repeat');
  assert.equal(intent('gaddha'), null);
  assert.equal(intent(''), null);
});

// ---- safety words ----------------------------------------------------------------------------
const { safetyIntent } = require('../shared/spoken');

test('help words raise the alarm in Hindi, Hinglish and English', () => {
  for (const phrase of ['bachao', 'bachao bachao', 'help me', 'मदद करो', 'बचाओ', 'madad karo', 'accident ho gaya', 'SOS', 'ambulance bulao', 'एक्सीडेंट हो गया'])
    assert.equal(safetyIntent(phrase), 'help', phrase);
});

test('only a clear "I am fine" cancels an alert', () => {
  for (const phrase of ['main theek hoon', 'Main theek hun', 'मैं ठीक हूँ', 'sab theek hai', "I'm fine", 'I am OK', 'cancel', 'galti se dab gaya', 'false alarm', 'रद्द'])
    assert.equal(safetyIntent(phrase), 'fine', phrase);
});

test('doubt never cancels: "not fine" and "help, I am fine" stay as help', () => {
  for (const phrase of ['main theek nahi hoon', 'theek nahi hai', 'ठीक नहीं हूँ', "I'm not okay", 'not fine', 'help main theek hoon', 'bachao sab theek nahi'])
    assert.equal(safetyIntent(phrase), 'help', phrase);
  assert.equal(safetyIntent('kuch nahi'), null);
  assert.equal(safetyIntent('ruko'), null, 'a stray word from a bystander is not a cancel');
  assert.equal(safetyIntent(''), null);
});
