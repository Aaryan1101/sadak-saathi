'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseComplaint } = require('../server/parser');

test('parses the required Hinglish pothole example', () => {
  const result = parseComplaint('Main Sector 12 ke paas gaddha hai, bahut bada hai');
  assert.equal(result.category, 'Pothole');
  assert.equal(result.severity, 'High');
  assert.equal(result.landmark, 'Sector 12');
  assert.equal(result.description, 'Main Sector 12 ke paas gaddha hai, bahut bada hai');
});

test('parses Devanagari Hindi keywords and landmark', () => {
  const result = parseComplaint('मैं सेक्टर 12 के पास गड्ढा हूँ, बहुत बड़ा है');
  assert.equal(result.category, 'Pothole');
  assert.equal(result.severity, 'High');
  assert.equal(result.landmark, 'सेक्टर 12');
});

test('recognizes every category', () => {
  const cases = [
    ['There is a pothole here', 'Pothole'],
    ['Street light is not working', 'Streetlight'],
    ['Paani leakage from pipe', 'Water leakage'],
    ['Kachra near the road', 'Garbage'],
    ['Sadak toot and crack', 'Road damage'],
    ['Something is wrong', 'Other'],
  ];
  cases.forEach(([text, category]) => {
    assert.equal(parseComplaint(text).category, category);
  });
});

test('recognizes severity and gives urgent priority', () => {
  assert.equal(parseComplaint('urgent small pothole').severity, 'Urgent');
  assert.equal(parseComplaint('dangerous road').severity, 'High');
  assert.equal(parseComplaint('chhota gaddha').severity, 'Low');
  assert.equal(parseComplaint('gaddha').severity, 'Normal');
});

test('extracts common landmark patterns', () => {
  assert.equal(parseComplaint('Pothole near City Hospital').landmark, 'City Hospital');
  assert.equal(parseComplaint('Bus stand ke paas gaddha hai').landmark, 'Bus stand');
  assert.equal(parseComplaint('Gaddha City Hospital ke saamne').landmark, 'City Hospital');
  assert.equal(parseComplaint('Gaddha opposite the school').landmark, 'the school');
  assert.equal(parseComplaint('Gaddha on the road').landmark, '');
});

test('uses word boundaries instead of substring matches', () => {
  assert.equal(parseComplaint('smallish issue').severity, 'Normal');
  assert.equal(parseComplaint('potholes everywhere').category, 'Other');
  assert.equal(parseComplaint('a pothole is here').category, 'Pothole');
});

test('normalizes whitespace and caps description length', () => {
  const result = parseComplaint(`  gaddha   hai  ${'x'.repeat(600)}`);
  assert.ok(!result.description.includes('  '));
  assert.equal(result.description.length, 500);
});
