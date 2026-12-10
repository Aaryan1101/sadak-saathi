'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseComplaint, CATEGORIES, SEVERITIES, skeleton } = require('../shared/parser');

const p = (text) => parseComplaint(text);

test('the required Hinglish example: pothole, high severity, Sector 12', () => {
  const result = p('Main Sector 12 ke paas gaddha hai, bahut bada hai, bike wale gir rahe hain');
  assert.equal(result.category, 'Pothole');
  assert.equal(result.severity, 'High');
  assert.equal(result.landmark, 'Sector 12');
  assert.equal(result.categoryFound, true);
  assert.equal(result.landmarkFound, true);
});

test('Devanagari Hindi: category, severity and landmark', () => {
  const result = p('सेक्टर 12 के पास गड्ढा है, बहुत बड़ा है');
  assert.equal(result.category, 'Pothole');
  assert.equal(result.severity, 'High');
  assert.equal(result.landmark, 'सेक्टर 12');
  assert.equal(p('यहाँ बड़ा गड्ढे हैं').category, 'Pothole', 'inflected form गड्ढे');
});

test('Hinglish spelling variants all mean the same thing', () => {
  ['gaddha', 'gadha', 'gadda', 'gaddhaa', 'gadhha', 'gaddhe', 'khadda', 'khaddha'].forEach((word) => {
    assert.equal(p(`sadak par ${word} hai`).category, 'Pothole', word);
  });
  assert.equal(skeleton('gaddha'), skeleton('gadhha'));
});

test('every category, in English, Hinglish and Hindi', () => {
  const cases = [
    ['There is a pothole here', 'Pothole'],
    ['potholes everywhere on MG road', 'Pothole'],
    ['Street light is not working', 'Streetlight'],
    ['batti band hai', 'Streetlight'],
    ['Paani leakage from pipe', 'Water leakage'],
    ['पानी की पाइप फटी है', 'Water leakage'],
    ['Kachra utha nahi hai', 'Garbage'],
    ['कचरा पड़ा है', 'Garbage'],
    ['sadak tooti hui hai', 'Road damage'],
    ['road is broken and cracked', 'Road damage'],
    ['सड़क खराब है', 'Road damage'],
    ['open manhole near the school', 'Drain / manhole'],
    ['nali jam ho gayi', 'Drain / manhole'],
    ['Something is wrong', 'Other'],
  ];
  cases.forEach(([text, category]) => assert.equal(p(text).category, category, text));
  assert.equal(p('Something is wrong').categoryFound, false, 'unknown category triggers the follow-up question');
  CATEGORIES.forEach((category) => assert.ok(typeof category === 'string'));
});

test('other Indian languages: pothole words are recognised (beta)', () => {
  assert.equal(p('रस्त्यावर मोठा खड्डा आहे').category, 'Pothole');
  assert.equal(p('રસ્તા પર મોટો ખાડો છે').category, 'Pothole');
  assert.equal(p('রাস্তায় বড় গর্ত').category, 'Pothole');
  assert.equal(p('சாலையில் பெரிய குழி').category, 'Pothole');
  assert.equal(p('రోడ్డు మీద గుంత ఉంది').category, 'Pothole');
  assert.equal(p('ರಸ್ತೆಯಲ್ಲಿ ದೊಡ್ಡ ಗುಂಡಿ').category, 'Pothole');
});

test('severity: urgent, high, low, normal', () => {
  assert.equal(p('urgent small pothole').severity, 'Urgent');
  assert.equal(p('gaddhe mein gir kar ek aadmi zakhmi ho gaya').severity, 'Urgent');
  assert.equal(p('open manhole near school, child fell').severity, 'Urgent');
  assert.equal(p('dangerous road').severity, 'High');
  assert.equal(p('bahut bada gaddha').severity, 'High');
  assert.equal(p('ek accident ho chuka hai yahan').severity, 'High');
  assert.equal(p('chhota gaddha').severity, 'Low');
  assert.equal(p('gaddha').severity, 'Normal');
  assert.equal(p('gaddha').severityFound, false);
});

test('negation: "no accident" must not escalate, and does not leak across clauses', () => {
  assert.equal(p('koi accident nahi hua, chhota gaddha hai').severity, 'Low');
  assert.equal(p('no accident but big pothole').severity, 'High');
  assert.equal(p('gaddha bada nahi hai').severity, 'Normal');
  assert.equal(p('accident hua hai gaddha ke paas').severity, 'High');
  assert.equal(p('sadak par accident nahi hua par gaddha bada hai').severity, 'High');
});

test('"light is not working" is the complaint, not a negation', () => {
  assert.equal(p('Street light is not working near bus stand').category, 'Streetlight');
});

test('landmarks: sector, "ke paas", "near", Devanagari, and noise-word cleanup', () => {
  assert.equal(p('Pothole near City Hospital').landmark, 'City Hospital');
  assert.equal(p('Bus stand ke paas gaddha hai').landmark, 'Bus stand');
  assert.equal(p('Gaddha City Hospital ke saamne').landmark, 'City Hospital');
  assert.equal(p('gadhha hai city hospital ke saamne').landmark, 'city hospital');
  assert.equal(p('Gaddha opposite the school').landmark, 'school');
  assert.equal(p('Gaddha on the road').landmark, '');
  assert.equal(p('gaddha hai ward 5 mein').landmark, 'ward 5');
  assert.equal(p('accident hua hai gaddha ke paas').landmark, '', 'the complaint noun is not a place');
  assert.equal(p('गांधी चौक के पास गड्ढा है').landmark, 'गांधी चौक');
});

test('word boundaries: no substring false positives', () => {
  assert.equal(p('smallish issue').severity, 'Normal');
  assert.equal(p('a pothole is here').category, 'Pothole');
  assert.equal(p('the hotel is nice').category, 'Other');
  assert.equal(p('wholesale market').category, 'Other');
});

test('normalizes whitespace, strips quotes and caps description length', () => {
  const result = p(`  "gaddha   hai  ${'x'.repeat(600)}"`);
  assert.ok(!result.description.includes('  '));
  assert.equal(result.description.length, 500);
  assert.equal(p('').category, 'Other');
  assert.equal(p(undefined).description, '');
});

test('exports consistent enums', () => {
  assert.deepEqual(SEVERITIES, ['Low', 'Normal', 'High', 'Urgent']);
  assert.ok(CATEGORIES.includes('Other') && CATEGORIES.includes('Drain / manhole'));
});

// ---- wider civic coverage ------------------------------------------------------------------
const wide = [
  ['footpath pe dukaan ka kabza hai', 'Footpath / encroachment'],
  ['traffic signal kharab hai chauraha par', 'Traffic signal / signage'],
  ['bijli ka khula taar gira hua hai', 'Electrical hazard'],
  ['nal mein paani nahi aa raha', 'Water supply'],
  ['public toilet bahut gandi hai', 'Public toilet'],
  ['awara kutte bahut hain yahan', 'Stray animals'],
  ['ped gir gaya hai park ke paas', 'Tree / park'],
  ['bahut shor aur dhuan ho raha hai', 'Pollution / noise'],
];
for (const [text, category] of wide) {
  test(`parser covers civic problem beyond potholes: "${text}"`, () => {
    assert.equal(parseComplaint(text).category, category);
  });
}

test('strict (ambient) mode ignores weak words but keeps strong ones', () => {
  assert.equal(parseComplaint('park mein chalte hain', { strict: true }).category, 'Other');
  assert.equal(parseComplaint('yahan gaddha hai', { strict: true }).category, 'Pothole');
});

// ---- real Hindi / Hinglish phrasing (regression corpus) -----------------------------------
const corpus = [
  ['गली में बहुत बड़ा गड्ढा हो गया है', 'Pothole'], ['road me khadda hai bahut', 'Pothole'], ['गढ्ढा है रोड पर', 'Pothole'],
  ['सड़क उखड़ गई है', 'Road damage'], ['road kharab hai poori', 'Road damage'],
  ['खंभे की लाइट खराब है', 'Streetlight'], ['batti nahi jal rahi raat ko andhera rehta hai', 'Streetlight'],
  ['paani beh raha hai sadak par', 'Water leakage'], ['पाइप फट गया है पानी बह रहा है', 'Water leakage'],
  ['kooda uthane koi nahi aaya', 'Garbage'], ['safai nahi hui', 'Garbage'],
  ['naali band hai ganda paani bhar gaya', 'Drain / manhole'], ['मैनहोल का ढक्कन खुला है', 'Drain / manhole'],
  ['thele walon ne footpath gher liya', 'Footpath / encroachment'],
  ['सिग्नल खराब है', 'Traffic signal / signage'],
  ['करंट लग रहा है खंभे में', 'Electrical hazard'],
  ['gande paani aa raha hai nal mein', 'Water supply'], ['tanker nahi aaya', 'Water supply'],
  ['sulabh shauchalay mein paani nahi', 'Public toilet'],
  ['सड़क पर गाय बैठी रहती हैं', 'Stray animals'], ['bandar pareshan kar rahe hain', 'Stray animals'],
  ['park ki ghaas badh gayi hai', 'Tree / park'],
  ['DJ raat bhar bajta hai', 'Pollution / noise'],
];
for (const [text, category] of corpus) {
  test(`corpus: "${text}" -> ${category}`, () => assert.equal(p(text).category, category));
}

test('"gayi/gaya" (went) is never mistaken for "gaay" (cow)', () => {
  for (const text of ['sadak toot gayi hai', 'paani nahi aa raha, pipe phat gaya', 'bijli chali gayi'])
    assert.notEqual(p(text).category, 'Stray animals', text);
});

test('"night" as a time is not severity; real danger to life is Urgent', () => {
  assert.equal(p('kal raat se gaddha hai').severity, 'Normal');
  assert.equal(p('jaan ka khatra hai gaddha').severity, 'Urgent');
  assert.equal(p('जान का खतरा है, गड्ढा').severity, 'Urgent');
});

test('"outside my house" is not a usable landmark (so a real place is still asked for)', () => {
  assert.equal(p('मेरे घर के बाहर नाली जाम है').landmark, '');
  assert.equal(p('mere ghar ke samne kachra hai').landmark, '');
  assert.equal(p('sadar bazaar ke samne kachra hai').landmark, 'sadar bazaar');
});
