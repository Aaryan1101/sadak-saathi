'use strict';

/**
 * Fills a data folder with realistic DEMO complaints and funnel events so the
 * admin dashboard and impact page can be shown without waiting for real reports.
 *
 *   npm run seed                 -> ./data   (refuses if complaints already exist)
 *   npm run seed -- --force      -> adds demo data anyway
 *   DATA_FILE=/tmp/x.json npm run seed
 *
 * Every demo complaint is flagged "demo": true and uses SS-2026-9xxxxx numbers.
 */
const path = require('node:path');
const crypto = require('node:crypto');
const { createStore } = require('../server/store');
const { departmentFor } = require('../server/domain');

const file = process.env.DATA_FILE || path.join(__dirname, '..', 'data', 'complaints.json');
const store = createStore(file);
if (store.getAll().length && !process.argv.includes('--force')) {
  console.error('Complaints already exist. Re-run with --force to add demo data anyway.');
  process.exit(1);
}

const DAY = 24 * 60 * 60 * 1000;
const now = Date.now();
const spots = [
  ['Sector 12, near City Hospital', 28.5821, 77.3189],
  ['Gandhi Chowk', 28.5848, 77.3135],
  ['Sector 15 market', 28.5802, 77.3256],
  ['Bus stand, Sector 14', 28.5779, 77.3212],
  ['Govt. Girls School gate', 28.5866, 77.3231],
  ['Metro pillar 112', 28.5831, 77.3102],
  ['Sector 18 crossing', 28.5701, 77.3258],
  ['Sai Mandir road', 28.5894, 77.3168],
];
const descriptions = {
  Pothole: ['Bada gaddha hai, bike wale gir rahe hain', 'Main road par gehra gaddha, raat mein dikhta nahi', 'Chhota gaddha hai par badh raha hai'],
  'Road damage': ['Sadak tooti hui hai, kinare se ukhad rahi hai', 'Cracks pad gaye hain poori lane mein'],
  Streetlight: ['Streetlight band hai, andhera rehta hai', 'Teen batti kharab hain'],
  'Water leakage': ['Paani ki pipe leak ho rahi hai, sadak par paani bhar gaya'],
  Garbage: ['Kachra do hafte se utha nahi hai'],
  'Drain / manhole': ['Manhole ka dhakkan khula hai, school ke bachche yahan se jaate hain'],
  'Footpath / encroachment': ['Footpath par dukaan ka kabza hai, paidal chalne ki jagah nahi'],
  'Traffic signal / signage': ['Chauraha ka traffic signal band hai'],
  'Electrical hazard': ['Bijli ka khula taar latak raha hai'],
  'Water supply': ['Teen din se nal mein paani nahi aa raha'],
  'Public toilet': ['Public toilet bahut gandi hai, paani nahi hai'],
  'Stray animals': ['Awara kutte bachchon ke peeche padte hain'],
  'Tree / park': ['Ped ki badi daal gir gayi hai sadak par'],
  'Pollution / noise': ['Raat bhar tez shor aur dhuan hota hai'],
};
const mix = [
  ['Pothole', 'High'], ['Pothole', 'Urgent'], ['Pothole', 'Normal'], ['Pothole', 'High'], ['Pothole', 'Low'],
  ['Road damage', 'Normal'], ['Road damage', 'High'], ['Streetlight', 'Normal'], ['Streetlight', 'High'],
  ['Water leakage', 'Normal'], ['Garbage', 'Low'], ['Drain / manhole', 'Urgent'],
  ['Footpath / encroachment', 'Normal'], ['Traffic signal / signage', 'High'], ['Electrical hazard', 'Urgent'], ['Water supply', 'Normal'],
  ['Public toilet', 'Low'], ['Stray animals', 'High'], ['Tree / park', 'Normal'], ['Pollution / noise', 'Low'],
];
const languages = ['hi-IN', 'hi-IN', 'hi-IN', 'en-IN', 'en-IN', 'mr-IN', 'ta-IN', 'bn-IN'];

let serial = 900000;
const nextId = () => `SS-2026-${String(serial++)}`;
const iso = (ms) => new Date(ms).toISOString();

const complaints = [];
for (let index = 0; index < 36; index += 1) {
  const [category, severity] = mix[index % mix.length];
  const [landmark, lat, lng] = spots[index % spots.length];
  const ageDays = (index * 1.7) % 26 + 0.3;
  const createdMs = now - ageDays * DAY;
  const texts = descriptions[category];
  const language = languages[index % languages.length];
  const supporters = index % 5 === 0 ? 3 + (index % 4) : index % 3 === 0 ? 1 : 0;
  const base = {
    id: nextId(),
    category,
    severity,
    landmark,
    description: texts[index % texts.length],
    lat: Number((lat + (index % 7) * 0.00011).toFixed(6)),
    lng: Number((lng + (index % 5) * 0.00013).toFixed(6)),
    accuracy: 8 + (index % 4) * 6,
    language,
    inputMode: index % 9 === 0 ? 'text' : 'voice',
    provider: index % 9 === 0 ? 'text' : 'browser',
    hasPhoto: false,
    contactName: '',
    contactPhone: '',
    department: departmentFor(category),
    status: 'Pending',
    adminNote: '',
    supporters,
    confirmedFixed: 0,
    disputes: 0,
    reopenCount: 0,
    tokenHash: crypto.randomBytes(32).toString('hex'),
    municipal: { sync: 'not_configured', attempts: 0, reference: '' },
    history: [{ at: iso(createdMs), status: 'Pending', note: 'Complaint received.', by: 'citizen' }],
    createdAt: iso(createdMs),
    updatedAt: iso(createdMs),
    demo: true,
  };

  const push = (status, note, atMs, by = 'admin') => {
    base.status = status;
    base.adminNote = note || base.adminNote;
    base.updatedAt = iso(atMs);
    base.history.push({ at: iso(atMs), status, note: note || '', by });
  };

  const roll = index % 6;
  if (roll === 1) push('In review', 'Site engineer will inspect.', createdMs + 0.5 * DAY);
  if (roll === 2) {
    push('In review', 'Site engineer will inspect.', createdMs + 0.5 * DAY);
    push('In progress', 'Crew assigned. Work planned for this week.', createdMs + 2 * DAY);
  }
  if (roll === 3 || roll === 4) {
    push('In progress', 'Crew assigned.', createdMs + 1 * DAY);
    const fixedAfter = 2 + (index % 9);
    if (createdMs + fixedAfter * DAY < now) {
      push('Resolved', 'Patched with cold-mix asphalt.', createdMs + fixedAfter * DAY);
      base.resolvedAt = iso(createdMs + fixedAfter * DAY);
      base.confirmedFixed = index % 4 === 0 ? 0 : 2 + (index % 3);
      if (index === 22) {
        base.disputes = 2;
      }
    }
  }
  if (index === 27) {
    push('Resolved', 'Filled.', createdMs + 2 * DAY);
    base.resolvedAt = iso(createdMs + 2 * DAY);
    base.disputes = 1;
    base.reopenedAt = iso(createdMs + 5 * DAY);
    base.reopenCount = 1;
    push('Reopened', 'The person who reported it says the road is not fixed.', createdMs + 5 * DAY, 'citizen');
    base.resolvedAt = null;
  }
  if (index === 31) push('Rejected', 'Private road, not under municipal control. Referred to the society.', createdMs + 1 * DAY);
  complaints.push(base);
}
store.saveAll([...store.getAll(), ...complaints]);

// Funnel events across languages, so the "does voice work for everyone?" table has content.
const base = Date.now() - 3 * DAY;
let n = 0;
function session(lang, provider, outcome) {
  const sid = `demo-${n += 1}-${crypto.randomBytes(3).toString('hex')}`;
  const t = base + n * 60000;
  const ev = (name, ms, extra = {}) => store.addEvent({ name, sid, lang, provider, ms, t: t + ms, ...extra });
  ev('voice_start', 0);
  if (outcome === 'error') return ev('voice_error', 2500);
  ev('voice_text', 5000);
  if (outcome === 'followup' || outcome === 'followup-lost') ev('followup', 7000);
  if (outcome === 'text') ev('text_fallback', 9000);
  if (outcome === 'drop') return;
  ev('confirm_view', 11000);
  if (outcome === 'followup-lost') return;
  ev('submit', 16000 + (n % 7) * 2500);
}
[['hi-IN', 40, ['ok', 'ok', 'ok', 'followup', 'ok', 'text', 'drop']], ['en-IN', 25, ['ok', 'ok', 'followup', 'ok', 'ok', 'drop']],
 ['mr-IN', 8, ['ok', 'followup', 'error', 'followup', 'drop']], ['ta-IN', 7, ['followup', 'error', 'followup-lost', 'ok', 'text']],
 ['bn-IN', 6, ['ok', 'followup', 'error', 'drop']]].forEach(([lang, count, pattern]) => {
  for (let i = 0; i < count; i += 1) session(lang, 'browser', pattern[i % pattern.length]);
});

console.log(`Added ${complaints.length} demo complaints and ${n} demo voice sessions to ${file}`);
