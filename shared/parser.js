/* Sadak Saathi complaint parser.
 *
 * One file, two runtimes: loaded with require() by the server and with a plain
 * <script> tag by the browser, so the exact same understanding runs on the phone
 * (instant, works offline) and on the server (/api/parse, validation).
 *
 * It is deliberately rule-based: no API key, no network, deterministic, testable.
 * Romanised Hindi (Hinglish) has no spelling standard, so Latin-script text is
 * reduced to a phonetic "skeleton" before matching: gaddha / gadha / gadda /
 * gaddhaa all become the same token. Devanagari and other Indian scripts are
 * matched by stem because those languages inflect (गड्ढा / गड्ढे / गड्ढों).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SadakParser = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const CATEGORY_RULES = [
    {
      category: 'Pothole',
      keywords: [
        'gaddha', 'gadha', 'gaddhe', 'gadda', 'khadda', 'khaddha', 'khadhdha', 'pothole', 'potholes', 'pot hole', 'hole in the road', 'hole in road', 'crater',
        'गड्ढा', 'गड्ढे', 'गड्ढ', 'गड्डा', 'गड्डे', 'खड्डा', 'खड्डे', 'गढ्ढ',
        // Marathi, Gujarati, Bengali, Tamil, Telugu, Kannada, Punjabi, Malayalam
        'खड्ड', 'ખાડો', 'ખાડા', 'গর্ত', 'குழி', 'గుంత', 'ಗುಂಡಿ', 'ਟੋਏ', 'ਟੋਆ', 'ਖੱਡ', 'കുഴി',
      ],
    },
    {
      category: 'Drain / manhole',
      keywords: [
        'manhole', 'man hole', 'open manhole', 'open drain', 'nali', 'naali', 'nala', 'sewer', 'sewage', 'drain', 'gutter', 'naali band', 'nali band', 'naali jam', 'nali jam', 'naale', 'paani bhar', 'pani bhar', 'water logging', 'waterlogging', 'water logging', 'jalbharav', 'jal bharav',
        'मैनहोल', 'ढक्कन', 'नाली', 'नाला', 'नाली जाम', 'नाली बंद', 'पानी भर', 'सीवर', 'गटर', 'जलभराव', 'जल भराव',
        'ગટર', 'নর্দমা', 'சாக்கடை', 'డ్రైనేజీ', 'ಚರಂಡಿ', 'ਨਾਲੀ',
      ],
    },
    {
      category: 'Streetlight',
      keywords: [
        'streetlight', 'street light', 'streetlamp', 'street lamp', 'lamp post', 'batti', 'light band', 'light nahi', 'light kharab', 'light kharaab', 'light bandh', 'khambe ki light', 'khamba light', 'pole light', 'pole ki light', 'roshni nahi', 'lights off', 'andhera', 'dark road',
        'बत्ती', 'बत्तियां', 'अंधेरा', 'स्ट्रीट लाइट', 'स्ट्रीटलाइट', 'लाइट बंद', 'लाइट नहीं', 'लाइट खराब', 'लाइट ख़राब', 'खंभे की लाइट', 'खम्बे की लाइट', 'रोशनी नहीं',
        'દીવો', 'બત્તી', 'আলো', 'விளக்கு', 'వీధి దీపం', 'ದೀಪ', 'ਬੱਤੀ',
      ],
    },
    {
      category: 'Water leakage',
      keywords: [
        'paani', 'pani', 'water leak', 'water leakage', 'leakage', 'leak', 'leaking', 'pipe', 'pipeline', 'pipe toot',
        'पानी', 'रिसाव', 'पाइप', 'लीकेज', 'लीक', 'पाईप',
        'પાણી', 'পানি', 'জল', 'தண்ணீர்', 'నీరు', 'ನೀರು', 'ਪਾਣੀ',
      ],
    },
    {
      category: 'Garbage',
      keywords: [
        'kachra', 'kooda', 'kuda', 'garbage', 'trash', 'waste', 'dump', 'dumping', 'safai', 'gandagi', 'gandgi', 'dustbin', 'kachre',
        'कचरा', 'कचरे', 'कूड़ा', 'कूड़े', 'कुड़ा', 'सफाई', 'सफ़ाई', 'गंदगी', 'डस्टबिन',
        'કચરો', 'আবর্জনা', 'குப்பை', 'చెత్త', 'ಕಸ', 'ਕੂੜਾ',
      ],
    },
    {
      category: 'Road damage',
      keywords: [
        'sadak toot', 'sadak tuti', 'tuti sadak', 'toot gayi', 'tooti sadak', 'sadak kharab', 'kharab sadak', 'road kharab', 'sadak ukhad', 'road damage', 'road damaged', 'damaged road',
        'broken road', 'road broken', 'road is broken', 'crack', 'cracks', 'cracked', 'uneven road', 'speed breaker toot', 'footpath toot', 'footpath broken', 'sinkhole',
        'सड़क टूट', 'टूटी सड़क', 'सड़क खराब', 'खराब सड़क', 'दरार', 'दरारें', 'सड़क उखड़', 'फुटपाथ टूट', 'रोड खराब', 'रोड टूट',
        'रस्ता खराब', 'रस्ता तुटला', 'રસ્તો તૂટ', 'রাস্তা ভাঙ্গা', 'சாலை சேதம்', 'రోడ్డు పాడైంది', 'ರಸ್ತೆ ಹಾಳು', 'ਸੜਕ ਟੁੱਟ',
      ],
    },
    {
      category: 'Footpath / encroachment',
      keywords: [
        'encroachment', 'encroached', 'atikraman', 'kabza', 'kabja', 'illegal parking', 'wrong parking', 'parking', 'thela', 'tapri', 'footpath blocked', 'footpath par', 'pavement blocked', 'illegal construction', 'illegal shop',
        'अतिक्रमण', 'कब्जा', 'कब्ज़ा', 'अवैध पार्किंग', 'पार्किंग', 'ठेला', 'फुटपाथ पर', 'अवैध निर्माण', 'अवैध दुकान',
      ],
    },
    {
      category: 'Traffic signal / signage',
      keywords: [
        'traffic signal', 'signal kharab', 'signal band', 'signal not working', 'traffic light', 'red light not working', 'signboard', 'sign board', 'road sign', 'zebra crossing', 'speed breaker', 'speed bump', 'no signal', 'traffic jam', 'jam lagta',
        'ट्रैफिक सिग्नल', 'सिग्नल खराब', 'सिग्नल बंद', 'ट्रैफिक लाइट', 'साइन बोर्ड', 'ज़ेबरा क्रॉसिंग', 'स्पीड ब्रेकर', 'जाम',
      ],
    },
    {
      category: 'Electrical hazard',
      keywords: [
        'hanging wire', 'wire latak', 'wires hanging', 'taar latak', 'taar latka', 'bijli ka taar', 'bijli taar', 'khula taar', 'khule taar', 'taar gira', 'taar toota', 'nanga taar', 'bijli ka khula', 'open wire', 'exposed wire', 'live wire', 'sparking', 'spark', 'transformer', 'electric pole', 'bijli ka khamba', 'khamba jhuka', 'khamba gir', 'current lag', 'electric shock', 'short circuit', 'meter box khula',
        'बिजली का तार', 'तार लटक', 'तार लटका', 'खुला तार', 'ट्रांसफार्मर', 'बिजली का खंभा', 'खंभा झुका', 'करंट', 'चिंगारी', 'शॉर्ट सर्किट',
      ],
    },
    {
      category: 'Water supply',
      keywords: [
        'no water', 'water supply', 'water not coming', 'paani nahi aa', 'pani nahi aa', 'paani nahi aata', 'pani nahi aata', 'paani ki supply', 'pani ki supply', 'dirty water supply', 'gandha paani aa', 'ganda paani aa', 'gande paani aa', 'gandha pani aa', 'ganda pani aa', 'gande paani ki supply', 'contaminated water', 'smelly water', 'tanker', 'nal mein', 'nal me', 'tap', 'borewell', 'low pressure', 'pressure kam',
        'पानी नहीं आ', 'पानी की सप्लाई', 'गंदा पानी आ', 'गंदे पानी की', 'नल', 'टैंकर', 'बोरवेल', 'दूषित पानी',
      ],
    },
    {
      category: 'Public toilet',
      keywords: [
        'toilet', 'toilets', 'public toilet', 'urinal', 'shauchalaya', 'shauchalay', 'shauchaalay', 'sulabh', 'sulabh shauchalay', 'washroom', 'toilet band', 'toilet gandi', 'toilet locked',
        'शौचालय', 'सुलभ', 'टॉयलेट', 'मूत्रालय', 'वॉशरूम',
      ],
    },
    {
      category: 'Stray animals',
      keywords: [
        'stray dog', 'stray dogs', 'stray cattle', 'stray cow', 'stray animals', 'awara', 'aawara', 'avara', 'kutte', 'kutta', 'kuttey', 'gaay baith', 'gai baith', 'gaay ghoom', 'gai ghoom', 'gaay sadak', 'gai sadak', 'cow', 'cows', 'gaayen', 'gaye sadak', 'saand', 'bandar', 'monkey', 'dog bite', 'dead animal', 'dead dog', 'dead cow', 'mara hua jaanwar', 'jaanwar', 'cattle on road', 'cows on road',
        'आवारा', 'कुत्ते', 'कुत्ता', 'गाय', 'सांड', 'बंदर', 'मरा हुआ जानवर', 'मरा जानवर', 'जानवर', 'मृत पशु',
      ],
    },
    {
      category: 'Tree / park',
      keywords: [
        'fallen tree', 'tree fell', 'tree fallen', 'tree', 'trees', 'ped gir', 'ped', 'pedh', 'branch', 'dali', 'park', 'ghaas', 'ghas', 'garden', 'bagicha', 'bench', 'playground', 'tree trimming', 'broken bench',
        'पेड़', 'पेड़ गिर', 'डाली', 'पार्क', 'बगीचा', 'बेंच', 'खेल का मैदान', 'पेड़ की टहनी',
      ],
    },
    {
      category: 'Pollution / noise',
      keywords: [
        'pollution', 'polluted', 'smoke', 'dhuan', 'dhuaan', 'burning', 'open burning', 'burning garbage', 'kachra jal', 'kachra jala', 'kachra jalaya', 'noise', 'shor', 'loudspeaker', 'loud speaker', 'dj', 'sound system', 'tez awaaz', 'tej awaaz', 'tez awaz', 'loud music', 'dust', 'dhool', 'construction dust', 'bad smell', 'badboo', 'air quality',
        'प्रदूषण', 'धुआं', 'धुआँ', 'जलाया', 'कचरा जल', 'शोर', 'लाउडस्पीकर', 'डीजे', 'तेज आवाज', 'तेज़ आवाज़', 'धूल', 'बदबू', 'दुर्गंध',
      ],
    },
  ];

  // Order matters: the first rule with a (non-negated) hit decides the level.
  const SEVERITY_RULES = [
    {
      severity: 'Urgent',
      keywords: [
        'urgent', 'turant', 'emergency', 'jaldi', 'immediately', 'injured', 'injury', 'zakhmi', 'chot lagi', 'chot aayi', 'khoon', 'blood', 'koi mara', 'mar gaya', 'maut', 'death', 'died', 'ambulance', 'hospital le gaye',
        'bachcha gir', 'bacche gir', 'bachche gir', 'child fell', 'children fell', 'kid fell', 'open manhole', 'manhole khula', 'khula manhole', 'live wire', 'current laga', 'bijli ka taar', 'fatal', 'jaan ka khatra', 'jaan khatre', 'jaan jokhim', 'bahut serious',
        'तुरंत', 'आपातकाल', 'जल्दी', 'घायल', 'जख्मी', 'ज़ख्मी', 'चोट', 'खून', 'कोई मरा', 'मर गया', 'मौत', 'एम्बुलेंस', 'एंबुलेंस', 'बच्चा गिर', 'बच्चे गिर', 'खुला मैनहोल', 'मैनहोल खुला', 'खुला नाला',
        'जान का खतरा', 'जान जोखिम', 'बहुत सीरियस', 'तातडीने', 'ઇમરજન્સી', 'জরুরি', 'அவசரம்', 'అత్యవసరం', 'ತುರ್ತು', 'ਐਮਰਜੈਂਸੀ',
      ],
    },
    {
      severity: 'High',
      keywords: [
        'bahut bada', 'bohot bada', 'bahut badi', 'bahut gehra', 'bahut gahra', 'gehra', 'gahra', 'bada', 'badi', 'huge', 'big', 'very big', 'very large', 'very deep', 'deep', 'big hole', 'large',
        'accident', 'accidents', 'durghatna', 'gir rahe', 'gir rahi', 'gir gaya', 'gir gayi', 'gir gaye', 'girte', 'girna', 'fall', 'falling', 'fell', 'slip', 'slipping', 'skid', 'crash',
        'dangerous', 'danger', 'khatarnak', 'khatra', 'risky', 'bike wale', 'bike walo', 'scooter', 'two wheeler', 'rickshaw palat', 'school', 'bachche', 'bacche', 'children', 'raat mein dikhta nahi', 'raat ko dikhta nahi', 'at night', 'andhere mein', 'bahut zyada', 'bahut kharab', 'bahut kharaab',
        'बहुत बड़ा', 'बहुत बड़ी', 'बहुत गहरा', 'बहुत गहरी', 'गहरा', 'गहरी', 'बड़ा', 'बड़ी', 'दुर्घटना', 'एक्सीडेंट', 'गिर रहे', 'गिर रही', 'गिर गया', 'गिर गई', 'गिर गए', 'गिरते', 'खतरनाक', 'ख़तरनाक', 'खतरा', 'बाइक वाले', 'स्कूल', 'बच्चे', 'रात में दिखता नहीं', 'बहुत ज्यादा', 'बहुत ज़्यादा', 'बहुत खराब',
        'मोठा', 'મોટો', 'বড়', 'பெரிய', 'పెద్ద', 'ದೊಡ್ಡ', 'ਵੱਡਾ',
      ],
    },
    {
      severity: 'Low',
      keywords: [
        'chhota', 'chhoti', 'chota', 'choti', 'thoda', 'thodi', 'halka', 'small', 'minor', 'little', 'slight',
        'छोटा', 'छोटी', 'छोटे', 'थोड़ा', 'थोड़ी', 'हल्का', 'हल्की', 'लहान', 'નાનો', 'ছোট', 'சிறிய', 'చిన్న', 'ಚಿಕ್ಕ', 'ਛੋਟਾ',
      ],
    },
  ];

  // Keywords safe to act on while merely overhearing background speech ("paani pila do"
  // or "park mein chalte hain" must never trigger anything). Only used when { strict: true }.
  const STRONG = new Set([
    'gaddha', 'gadha', 'gaddhe', 'gadda', 'khadda', 'khaddha', 'pothole', 'potholes', 'गड्ढा', 'गड्ढे', 'गड्डा', 'खड्डा',
    'manhole', 'man hole', 'open manhole', 'open drain', 'sewer', 'sewage', 'मैनहोल', 'सीवर',
    'streetlight', 'street light', 'स्ट्रीटलाइट', 'स्ट्रीट लाइट',
    'kachra', 'garbage', 'कचरा', 'कूड़ा', 'dustbin',
    'hanging wire', 'wire latak', 'taar latak', 'live wire', 'खुला तार', 'तार लटक',
    'stray dog', 'stray dogs', 'awara kutte', 'dog bite', 'dead animal', 'आवारा',
    'fallen tree', 'tree fell', 'ped gir', 'पेड़ गिर',
    'encroachment', 'atikraman', 'अतिक्रमण',
    'traffic signal', 'signal kharab', 'signal band', 'सिग्नल खराब', 'सिग्नल बंद',
    'sadak toot', 'tooti sadak', 'road damage', 'sadak kharab', 'सड़क टूट', 'टूटी सड़क', 'सड़क खराब',
    'water leak', 'water leakage', 'pipe toot', 'paani nahi aa', 'pani nahi aa', 'पानी नहीं आ', 'गंदा पानी आ',
    'public toilet', 'shauchalaya', 'शौचालय',
    'open burning', 'burning garbage', 'kachra jala', 'कचरा जल',
  ]);

  const CATEGORIES = CATEGORY_RULES.map((rule) => rule.category).concat('Other');
  const SEVERITIES = ['Low', 'Normal', 'High', 'Urgent'];

  const NATIVE = /[^\u0000-ɏ]/; // anything outside Latin = match by stem

  /** Phonetic skeleton for Romanised Hindi/English tokens. */
  function skeleton(word) {
    let w = String(word).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '');
    w = w.replace(/aa/g, 'a').replace(/ee/g, 'i').replace(/oo/g, 'u').replace(/ii/g, 'i').replace(/uu/g, 'u');
    w = w.replace(/w/g, 'v').replace(/z/g, 'j').replace(/ph/g, 'f');
    w = w.replace(/([bcdgjkpt])h+/g, '$1'); // dh, bh, kh, gh, th, ph...
    w = w.replace(/(.)\1+/g, '$1');
    if (w.length > 4 && w.endsWith('s')) w = w.slice(0, -1);
    if (w.length > 3) w = w.replace(/[aeiou]+$/, '');
    return w;
  }

  function normalizeToken(token) {
    return NATIVE.test(token) ? token.normalize('NFC') : skeleton(token);
  }

  // Negation only matters for severity ("koi accident nahi hua"). For categories,
  // "street light is not working" is the complaint itself.
  const NEGATE_AFTER_WORDS = ['nahi', 'nahin', 'nhi', 'na', 'not', 'nai', 'नहीं', 'ना', 'न', 'नही', 'नहि'];
  const NEGATE_BEFORE_WORDS = ['no', 'not', 'never', 'without', 'nahi', 'nahin', 'nhi', 'नहीं', 'नही'];
  const CLAUSE_BREAK_WORDS = ['zzclausezz', 'aur', 'and', 'lekin', 'par', 'but', 'और', 'लेकिन', 'पर'];
  const NEGATE_AFTER = new Set(NEGATE_AFTER_WORDS.map(normalizeToken));
  const NEGATE_BEFORE = new Set(NEGATE_BEFORE_WORDS.map(normalizeToken));
  const CLAUSE_BREAK = new Set(CLAUSE_BREAK_WORDS.map(normalizeToken));

  function tokenize(text) {
    return String(text || '')
      .normalize('NFC')
      .toLowerCase()
      .replace(/[,.;!?।]+/g, ' zzclausezz ')
      .split(/[^\p{L}\p{N}\p{M}']+/u)
      .filter(Boolean);
  }

  const compiledCache = new Map();
  function compile(keyword) {
    if (!compiledCache.has(keyword)) {
      const tokens = tokenize(keyword).map(normalizeToken);
      compiledCache.set(keyword, { tokens, native: NATIVE.test(keyword) });
    }
    return compiledCache.get(keyword);
  }

  function tokenMatches(textToken, keywordToken, native) {
    if (textToken === keywordToken) return true;
    // Inflected scripts: compare by stem (गड्ढे ~ गड्ढा).
    return native && textToken.startsWith(keywordToken.replace(/[ा-्ऀ-ः]+$/u, '') || keywordToken);
  }

  /** Returns the token index of the first match, or -1. Honors negation. */
  function findKeyword(tokens, keyword, checkNegation = false) {
    const { tokens: parts, native } = compile(keyword);
    if (!parts.length) return -1;
    for (let start = 0; start + parts.length <= tokens.length; start += 1) {
      let ok = true;
      for (let offset = 0; offset < parts.length; offset += 1) {
        if (!tokenMatches(tokens[start + offset], parts[offset], native)) { ok = false; break; }
      }
      if (!ok) continue;
      if (checkNegation && isNegated(tokens, start, start + parts.length - 1)) continue;
      return start;
    }
    return -1;
  }

  function isNegated(tokens, first, last) {
    for (let i = last + 1; i <= Math.min(tokens.length - 1, last + 3); i += 1) {
      if (NEGATE_AFTER.has(tokens[i])) return true;
      if (CLAUSE_BREAK.has(tokens[i])) break; // a new clause ends the negation window
    }
    for (let i = first - 1; i >= Math.max(0, first - 2); i -= 1) {
      if (CLAUSE_BREAK.has(tokens[i])) break;
      if (NEGATE_BEFORE.has(tokens[i])) return true;
    }
    return false;
  }

  function scoreRules(rules, tokens, field) {
    for (const rule of rules) {
      for (const keyword of rule.keywords) {
        if (findKeyword(tokens, keyword, true) !== -1) return rule[field];
      }
    }
    return null;
  }

  /** Category with most distinct keyword hits wins; ties go to rule order. */
  function detectCategory(tokens, strict = false) {
    let best = null;
    let bestScore = 0;
    for (const rule of CATEGORY_RULES) {
      let score = 0;
      for (const keyword of rule.keywords) {
        if (strict && !STRONG.has(keyword)) continue;
        if (findKeyword(tokens, keyword) !== -1) score += compile(keyword).tokens.length;
      }
      if (score > bestScore) { best = rule.category; bestScore = score; }
    }
    // "road" + "toot/kharab" style phrases are Road damage even next to "gaddha"? No:
    // a named pothole always wins because it is the more specific report.
    return best;
  }


  const LOCATOR_AFTER = /(?:near|opposite|beside|behind|next\s+to|in\s+front\s+of|ke\s+paas|ke\s+pass|ke\s+saamne|ke\s+samne|ke\s+samne|ke\s+piche|ke\s+bahar|ke\s+bagal|ke\s+nazdeek|ke\s+nazdik|paas|pass|samne|saamne)/;
  const STOP_AFTER = '(?:hai|hain|he|par|pe|mein|me|wala|wali|wale|gaddha|gadha|gadda|khadda|pothole|sadak|road|batti|light|paani|pani|kachra|kooda|manhole|nali|bahut|bada|badi|hua|hui|aur|and|is|there|has|have|है|हैं|पर|में|और|बहुत|बड़ा|बड़ी)';
  const WORDCHAR = '\\p{L}\\p{N}\\p{M}_';

  const COMPLAINT_PREFIX = new RegExp(
    '^(?:(?:main|mai|mein|meri|mere|hamare|hamari|yahan|yaha|ek|there\\s+is|there\'s|there\\s+are|i\\s+see|dekho|dekhiye|मैं|मेरे|यहाँ|यहां|एक)\\s+)*' +
    '(?:(?:bahut\\s+)?(?:bada|badi|chhota|chhoti|thoda|small|minor|big|huge|urgent|turant|dangerous|khatarnak|बहुत बड़ा|बड़ा|बड़ी|छोटा|छोटी|थोड़ा|तुरंत|खतरनाक)\\s+)?' +
    '(?:(?:gaddha|gadha|gaddhe|gadda|khadda|pothole|hole|streetlight|street light|batti|andhera|paani|pani|leakage|leak|pipe|pipeline|kachra|kooda|garbage|safai|gandagi|manhole|nali|sadak toot|tooti sadak|road damage|crack|cracks|road broken|गड्ढा|गड्ढे|बत्ती|अंधेरा|पानी|रिसाव|कचरा|कूड़ा|सड़क टूट|टूटी सड़क)\\s+)?',
    'iu',
  );

  function cleanLandmark(value) {
    return String(value)
      .trim()
      .replace(/^[\s,.:;-]+|[\s,.:;-]+$/g, '')
      .replace(COMPLAINT_PREFIX, '')
      .replace(/^(?:at|in|on|the|ek|is)\s+/i, '')
      .replace(/\s+/g, ' ')
      .slice(0, 120);
  }

  // A landmark that is only the complaint noun ("gaddha") is not a place.
  function placeOrEmpty(landmark) {
    if (!landmark) return '';
    const words = tokenize(landmark).map(normalizeToken);
    if (/^(?:mera|mere|meri|apne|apna|apni|hamare|hamara|hamari|my|our)?\s*(?:ghar|makan|home|house|gate|ghar ka gate)$/iu.test(landmark.trim()) || /^(?:मेरे|मेरा|मेरी|हमारे|अपने)?\s*(?:घर|मकान|गेट)$/u.test(landmark.trim())) return '';
    return words.length <= 2 && detectCategory(words) ? '' : landmark;
  }

  function findLandmark(text) {
    return placeOrEmpty(findLandmarkRaw(text));
  }

  function findLandmarkRaw(text) {
    const sector = text.match(new RegExp(`(?:^|[^${WORDCHAR}])((?:sector|sektor|सेक्टर|phase|फेज|block|ब्लॉक|ward|वार्ड|gali|गली)\\s*(?:no\\.?\\s*)?[\\p{N}]+[a-z]?)(?=$|[^${WORDCHAR}])`, 'iu'));
    const sectorName = sector ? cleanLandmark(sector[1]) : '';

    // "bus stand ke paas" -> bus stand
    const beforeRe = new RegExp(
      `([\\p{L}\\p{N}][\\p{L}\\p{N}\\p{M} .'-]{0,90}?)\\s+(?:ke\\s+(?:paas|pass|saamne|samne|piche|bahar|bagal|nazdeek|nazdik)|के\\s+(?:पास|सामने|पीछे|बाहर|बगल|नज़दीक|नजदीक))(?=$|[^${WORDCHAR}])`,
      'iu',
    );
    const before = text.match(beforeRe);
    if (before) {
      // "gaddha hai city hospital ke saamne": keep only what follows the verb.
      const clause = before[1].split(/(?:^|\s)(?:hai|hain|he|है|हैं)\s+/iu).pop();
      const landmark = cleanLandmark(clause);
      // "Main Sector 12 ke paas": prefer the explicit sector over leftover filler.
      if (landmark) return landmark.length < 3 && sectorName ? sectorName : landmark;
    }

    // "near City Hospital", "opposite Gandhi Chowk"
    const afterRe = new RegExp(
      `(?:^|[^${WORDCHAR}])${LOCATOR_AFTER.source}\\s+([\\p{L}\\p{N}][\\p{L}\\p{N}\\p{M} .'-]{0,90}?)(?=\\s+${STOP_AFTER}(?=$|[^${WORDCHAR}])|[,.!?;]|$)`,
      'iu',
    );
    const after = text.match(afterRe);
    if (after) {
      const landmark = cleanLandmark(after[1]);
      if (landmark) return landmark;
    }

    return sectorName;
  }

  /**
   * @param {string} text Raw speech transcript.
   * @returns {{category: string, severity: string, landmark: string, description: string,
   *            categoryFound: boolean, severityFound: boolean, landmarkFound: boolean}}
   */
  function parseComplaint(text, { strict = false } = {}) {
    const description = String(text || '')
      .trim()
      .replace(/\s+/g, ' ')
      .replace(/^["'“”‘’]+|["'“”‘’]+$/g, '')
      .slice(0, 500);
    const tokens = tokenize(description).map(normalizeToken);

    const category = detectCategory(tokens, strict);
    const severity = scoreRules(SEVERITY_RULES, tokens, 'severity');
    const landmark = findLandmark(description);
    // Live wires and open manholes hurt people: never file them below High.
    const floor = category === 'Electrical hazard' && (!severity || severity === 'Low' || severity === 'Normal') ? 'High' : null;

    return {
      category: category || 'Other',
      severity: floor || severity || 'Normal',
      landmark,
      description,
      categoryFound: Boolean(category),
      severityFound: Boolean(severity),
      landmarkFound: Boolean(landmark),
    };
  }

  // Raw rule tables, used to generate the Android listener's matcher (scripts/gen-android-rules.js)
  // so the phone and the server can never disagree about what a word means.
  const RULES = { CATEGORY_RULES, SEVERITY_RULES, STRONG: [...STRONG], NEGATE_AFTER_WORDS, NEGATE_BEFORE_WORDS, CLAUSE_BREAK_WORDS };

  return { parseComplaint, CATEGORIES, SEVERITIES, skeleton, tokenize, RULES };
});
