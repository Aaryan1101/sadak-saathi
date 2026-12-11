/* Spoken-input helpers shared by browser and server tests:
 *   - spokenDigits(): "SS 2026 zero zero four two one seven" / "ek do teen" / "१२३" -> "123"
 *   - extractComplaintRef(): complaint reference from a transcript
 *   - intent(): yes / no / skip / repeat from a short spoken answer (Hindi, Hinglish, English)
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SadakSpoken = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const WORD_DIGITS = {
    // English
    zero: 0, oh: 0, o: 0, one: 1, two: 2, to: 2, too: 2, three: 3, four: 4, for: 4, five: 5, six: 6, seven: 7, eight: 8, ate: 8, nine: 9,
    // Hindi / Hinglish
    shunya: 0, sunya: 0, ek: 1, do: 2, teen: 3, tin: 3, char: 4, chaar: 4, paanch: 5, panch: 5, paach: 5,
    chhe: 6, chhah: 6, chheh: 6, cheh: 6, chah: 6, chhai: 6, saat: 7, sat: 7, aath: 8, aat: 8, nau: 9, no: 9,
    // Devanagari
    'शून्य': 0, 'जीरो': 0, 'एक': 1, 'दो': 2, 'तीन': 3, 'चार': 4, 'पांच': 5, 'पाँच': 5, 'छह': 6, 'छः': 6, 'छे': 6, 'सात': 7, 'आठ': 8, 'नौ': 9,
  };
  const MULTIPLIERS = { double: 2, triple: 3, dabal: 2, 'डबल': 2, 'ट्रिपल': 3 };

  /** Digits only, in the order spoken. Handles "double five", Devanagari numerals and number words. */
  function spokenDigits(text) {
    const tokens = String(text || '')
      .normalize('NFC')
      .toLowerCase()
      .replace(/[०-९]/g, (digit) => String(digit.charCodeAt(0) - 0x0966))
      .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
      .split(/[^\p{L}\p{N}\p{M}]+/u)
      .filter(Boolean);

    let digits = '';
    let repeat = 1;
    tokens.forEach((token) => {
      if (/^\d+$/.test(token)) {
        digits += token.repeat(repeat);
        repeat = 1;
      } else if (Object.prototype.hasOwnProperty.call(MULTIPLIERS, token)) {
        repeat = MULTIPLIERS[token];
      } else if (Object.prototype.hasOwnProperty.call(WORD_DIGITS, token)) {
        digits += String(WORD_DIGITS[token]).repeat(repeat);
        repeat = 1;
      } else {
        repeat = 1;
      }
    });
    return digits;
  }

  /**
   * Turns whatever was typed or said into a lookup reference.
   * Speech engines mangle the year, so the six-digit serial is what matters:
   *   returns { id: 'SS-2026-004217' } for a full number, { serial: '004217' } for the last six digits.
   */
  function extractComplaintRef(text) {
    const raw = String(text || '');
    const full = raw.toUpperCase().match(/SS\s*[-–—]?\s*(\d{4})\s*[-–—]?\s*(\d{6})\b/);
    if (full) return { id: `SS-${full[1]}-${full[2]}`, serial: full[2] };
    const digits = spokenDigits(raw);
    if (digits.length >= 10) return { id: `SS-${digits.slice(-10, -6)}-${digits.slice(-6)}`, serial: digits.slice(-6) };
    if (digits.length >= 6) return { serial: digits.slice(-6) };
    return null;
  }

  const YES = ['haan', 'han', 'haa', 'ha', 'ji', 'ji haan', 'sahi', 'sahi hai', 'theek', 'theek hai', 'thik hai', 'bilkul', 'bhej do', 'bhejo', 'bhej dijiye', 'submit', 'send', 'yes', 'yeah', 'yep', 'ok', 'okay', 'correct', 'right', 'confirm', 'done', 'kar do', 'kardo',
    'हाँ', 'हां', 'जी', 'जी हाँ', 'जी हां', 'सही', 'सही है', 'ठीक', 'ठीक है', 'बिल्कुल', 'भेज दो', 'भेजो', 'भेज दीजिए', 'कर दो'];
  const NO = ['nahi', 'nahin', 'nhi', 'galat', 'mat', 'ruko', 'ruk', 'no', 'nope', 'wrong', 'cancel', 'stop', 'change', 'badlo', 'badal do', 'dobara',
    'नहीं', 'नही', 'गलत', 'ग़लत', 'रुको', 'रुक', 'मत', 'बदलो', 'बदल दो', 'दोबारा'];
  const SKIP = ['skip', 'chhodo', 'chhod do', 'rehne do', 'koi nahi', 'pata nahi', 'nahi pata', 'dont know', "don't know", 'no landmark', 'chhor do', 'aage', 'next',
    'छोड़ो', 'छोड़ दो', 'रहने दो', 'पता नहीं', 'आगे'];
  const REPEAT = ['repeat', 'phir se', 'dobara bolo', 'again', 'फिर से', 'दोबारा बोलो'];

  function includesPhrase(text, phrase) {
    const padded = ` ${text} `;
    return padded.includes(` ${phrase} `);
  }

  /** Short-answer intent. Skip beats no because "pata nahi" contains "nahi". */
  function intent(text) {
    const cleaned = String(text || '').normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}\p{M}' ]+/gu, ' ').replace(/\s+/g, ' ').trim();
    if (!cleaned) return null;
    if (SKIP.some((phrase) => includesPhrase(cleaned, phrase))) return 'skip';
    if (REPEAT.some((phrase) => includesPhrase(cleaned, phrase))) return 'repeat';
    if (NO.some((phrase) => includesPhrase(cleaned, phrase))) return 'no';
    if (YES.some((phrase) => includesPhrase(cleaned, phrase))) return 'yes';
    return null;
  }

  // ---- safety words ----------------------------------------------------------------------------
  const HELP = ['bachao', 'bachaao', 'bacha lo', 'bachalo', 'help', 'help me', 'madad', 'madad karo', 'meri madad karo', 'sos', 'emergency', 'ambulance', 'ambulance bulao', 'accident ho gaya', 'accident hua', 'hadsa', 'gir gaya', 'gir gayi',
    'बचाओ', 'बचा लो', 'मदद', 'मदद करो', 'मेरी मदद करो', 'एम्बुलेंस', 'एंबुलेंस', 'एक्सीडेंट हो गया', 'हादसा', 'दुर्घटना हो गई', 'गिर गया', 'गिर गई'];
  const FINE = ['main theek hoon', 'main theek hun', 'mai theek hu', 'mai theek hoon', 'theek hoon', 'theek hun', 'theek hu', 'main theek', 'sab theek', 'sab theek hai', 'safe hoon', 'safe hu', 'i am fine', "i'm fine", 'i am ok', "i'm ok", 'i am okay', "i'm okay", 'all ok', 'all okay', 'im fine', 'im ok', 'false alarm', 'galti se', 'cancel',
    'मैं ठीक हूँ', 'मैं ठीक हूं', 'मै ठीक हूँ', 'ठीक हूँ', 'ठीक हूं', 'मैं ठीक', 'सब ठीक', 'सब ठीक है', 'रद्द', 'गलती से'];
  const NOT_FINE = /\b(?:theek|thik|ok|okay|fine|safe)\s+(?:nahi|nahin|nhi|not)\b|\bnot\s+(?:ok|okay|fine|safe)\b|ठीक\s+(?:नहीं|नही)|\bnahi\s+(?:theek|thik)\b/iu;

  /**
   * Safety intent for the crash countdown and the SOS screen: 'help' | 'fine' | null.
   * Doubt always resolves toward help: "I am not fine" and "help, I am fine" never cancel an alert,
   * only a clear, unqualified "I am fine / cancel" does.
   */
  function safetyIntent(text) {
    const cleaned = String(text || '').normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}\p{M}' ]+/gu, ' ').replace(/\s+/g, ' ').trim();
    if (!cleaned) return null;
    if (NOT_FINE.test(cleaned)) return 'help';
    if (HELP.some((phrase) => includesPhrase(cleaned, phrase))) return 'help';
    if (FINE.some((phrase) => includesPhrase(cleaned, phrase))) return 'fine';
    return null;
  }

  return { spokenDigits, extractComplaintRef, intent, safetyIntent };
});
