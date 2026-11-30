'use strict';

const CATEGORY_RULES = [
  {
    category: 'Pothole',
    keywords: ['gaddha', 'gadha', 'gaddhe', 'gadda', 'pothole', 'hole', 'गड्ढा', 'गड्ढे', 'गड्ढों'],
  },
  {
    category: 'Streetlight',
    keywords: ['streetlight', 'street light', 'batti', 'light band', 'andhera', 'बत्ती', 'अंधेरा'],
  },
  {
    category: 'Water leakage',
    keywords: ['paani', 'pani', 'leakage', 'leak', 'pipe', 'pipeline', 'पानी', 'रिसाव', 'पाइप'],
  },
  {
    category: 'Garbage',
    keywords: ['kachra', 'kooda', 'garbage', 'safai', 'gandagi', 'कचरा', 'कूड़ा', 'सफाई', 'गंदगी'],
  },
  {
    category: 'Road damage',
    keywords: ['sadak toot', 'tooti sadak', 'road damage', 'crack', 'cracks', 'road broken', 'सड़क टूट', 'टूटी सड़क', 'दरार'],
  },
];

const SEVERITY_RULES = [
  {
    severity: 'Urgent',
    keywords: ['urgent', 'turant', 'emergency', 'khatarnak', 'injured', 'zakhmi', 'koi mara', 'तुरंत', 'आपातकाल', 'खतरनाक', 'घायल', 'जख्मी', 'कोई मरा'],
  },
  {
    severity: 'High',
    keywords: ['bahut bada', 'bada', 'accident', 'gir rahe', 'gir gaya', 'dangerous', 'danger', 'bike wale', 'बहुत बड़ा', 'बड़ा', 'दुर्घटना', 'गिर रहे', 'गिर गया'],
  },
  {
    severity: 'Low',
    keywords: ['chhota', 'chhoti', 'thoda', 'small', 'minor', 'छोटा', 'छोटी', 'थोड़ा'],
  },
];

const CATEGORIES = CATEGORY_RULES.map((rule) => rule.category);
const SEVERITIES = SEVERITY_RULES.map((rule) => rule.severity);

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Unicode-aware boundaries work for both English keywords and Hindi sentences.
function containsKeyword(text, keyword) {
  const pattern = new RegExp(
    `(?:^|[^\\p{L}\\p{N}_])${escapeRegExp(keyword)}(?=$|[^\\p{L}\\p{N}_])`,
    'iu',
  );
  return pattern.test(text);
}

function cleanLandmark(value) {
  const complaintPrefix = /^(?:(?:main|meri|mere|hamare|hamari|yahan|yaha|ek|there\s+is|there's)\s+)?(?:(?:bahut\s+)?(?:bada|badi|chhota|chhoti|thoda|small|minor|urgent|turant|dangerous|khatarnak|बहुत बड़ा|बड़ा|छोटा|छोटी|थोड़ा|तुरंत|खतरनाक)\s+)?(?:gaddha|gadha|gaddhe|gadda|pothole|hole|streetlight|street light|batti|andhera|paani|pani|leakage|leak|pipe|pipeline|kachra|kooda|garbage|safai|gandagi|sadak toot|tooti sadak|road damage|crack|cracks|road broken|गड्ढा|गड्ढे|बत्ती|अंधेरा|पानी|रिसाव|कचरा|कूड़ा|सड़क टूट|टूटी सड़क)\s+/iu;

  return value
    .trim()
    .replace(/^[\s,.:-]+|[\s,.:-]+$/g, '')
    .replace(complaintPrefix, '')
    .replace(/\s+/g, ' ')
    .slice(0, 120);
}

function findLandmark(text) {
  const sector = text.match(
    /(?:^|[^\p{L}\p{N}_])((?:sector|sektor|सेक्टर)\s+\d+[a-z]?)(?=$|[^\p{L}\p{N}_])/iu,
  );
  if (sector) return cleanLandmark(sector[1]);

  // A landmark before "ke paas" or "ke saamne": "bus stand ke paas".
  const before = text.match(
    /([\p{L}\p{N}][\p{L}\p{N} .'-]{0,90}?)\s+(?:ke\s+(?:paas|saamne)|के\s+(?:पास|सामने))(?=$|[^\p{L}\p{N}_])/iu,
  );
  if (before) {
    const landmark = cleanLandmark(before[1]);
    if (landmark) return landmark;
  }

  // A landmark after a locator: "near City Hospital" or "ke paas bus stand".
  const after = text.match(
    /(?:^|[^\p{L}\p{N}_])(?:near|opposite|ke\s+paas|ke\s+saamne|paas|पास)\s+([\p{L}\p{N}][\p{L}\p{N} .'-]{0,90}?)(?=\s+(?:hai|hain|par|pe|mein|me|wala|wali|gaddha|gadha|pothole|sadak|road|batti|light|paani|pani|kachra|kooda|है|हैं|पर|में)(?=$|[^\p{L}\p{N}_])|[,.!?;]|$)/iu,
  );
  if (after) return cleanLandmark(after[1]);

  return '';
}

/**
 * Rule-based complaint understanding. No external AI service or API key is used.
 * @param {string} text Raw speech transcript.
 * @returns {{category: string, severity: string, landmark: string, description: string}}
 */
function parseComplaint(text) {
  const description = String(text || '')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/^["'“”‘’]+|["'“”‘’]+$/g, '')
    .slice(0, 500);

  const categoryRule = CATEGORY_RULES.find((rule) =>
    rule.keywords.some((keyword) => containsKeyword(description, keyword)),
  );

  const severityRule = SEVERITY_RULES.find((rule) =>
    rule.keywords.some((keyword) => containsKeyword(description, keyword)),
  );

  return {
    category: categoryRule ? categoryRule.category : 'Other',
    severity: severityRule ? severityRule.severity : 'Normal',
    landmark: findLandmark(description),
    description,
  };
}

module.exports = {
  parseComplaint,
  CATEGORIES,
  SEVERITIES,
};
