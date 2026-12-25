// Matching guard (section 8.2 step 3): deterministic check that must pass for any answer-bank match.
// Embeddings score "Current CTC" and "Expected CTC" as near-identical; this rejects pairs that differ in meaning-
// changing details. Rejecting is always the safe direction: the field goes to the AI step or to the user.

export type GuardResult = { ok: true } | { ok: false; reason: string };

/** Each group: two (or more) sides; labels must sit on the same side (or neither mentions the group). */
const QUALIFIER_GROUPS: Array<{ name: string; sides: RegExp[] }> = [
  { name: 'current vs expected', sides: [/\b(current|present|existing|last\s+drawn)\b/i, /\b(expected|desired|expect(ing)?|target|asking)\b/i] },
  { name: 'start vs end', sides: [/\b(start|starting|begin|beginning|joining|commencement)\b/i, /\b(end|ending|finish|completion|completing|leaving|last\s+working)\b/i] },
  { name: 'min vs max', sides: [/\b(min|minimum|least|lowest)\b/i, /\b(max|maximum|most|highest)\b/i] },
  { name: 'from vs to', sides: [/\bfrom\b/i, /\b(to|till|until)\s+(date|month|year)\b|\bto\s*:/i] },
  { name: 'previous vs current', sides: [/\b(previous|former|past|earlier)\b/i, /\b(current|present|now)\b/i] },
  { name: 'first vs last', sides: [/\bfirst\b/i, /\b(last|final)\b/i] },
];

const EDUCATION_LEVELS: Array<{ name: string; re: RegExp }> = [
  { name: '10th', re: /\b(10th|tenth|ssc|sslc|class\s*(x|10)|matric(ulation)?|secondary\s+school)\b/i },
  { name: '12th', re: /\b(12th|twelfth|hsc|class\s*(xii|12)|intermediate|higher\s+secondary|pre[-\s]?university|puc)\b/i },
  { name: 'ug', re: /\b(ug|under\s*graduat\w*|graduation|bachelor'?s?|b\.?\s?tech|b\.\s?e\b|b\.?\s?sc|bca|b\.?\s?com|degree)\b/i },
  { name: 'pg', re: /\b(pg|post\s*graduat\w*|master'?s?|m\.?\s?tech|m\.?\s?sc|mca|mba)\b/i },
  { name: 'diploma', re: /\bdiploma\b/i },
];

// ~100 Indian cities plus place words; matched as whole words, lowercase.
const PLACES = [
  'mumbai', 'bombay', 'delhi', 'new delhi', 'ncr', 'gurgaon', 'gurugram', 'noida', 'greater noida', 'faridabad', 'ghaziabad',
  'bengaluru', 'bangalore', 'hyderabad', 'secunderabad', 'chennai', 'madras', 'kolkata', 'calcutta', 'pune', 'ahmedabad',
  'surat', 'vadodara', 'baroda', 'rajkot', 'gandhinagar', 'jaipur', 'jodhpur', 'udaipur', 'kota', 'lucknow', 'kanpur',
  'noida', 'agra', 'varanasi', 'prayagraj', 'allahabad', 'meerut', 'nagpur', 'nashik', 'aurangabad', 'thane', 'navi mumbai',
  'kolhapur', 'solapur', 'amravati', 'indore', 'bhopal', 'gwalior', 'jabalpur', 'raipur', 'bhilai', 'patna', 'ranchi',
  'jamshedpur', 'dhanbad', 'bhubaneswar', 'cuttack', 'guwahati', 'shillong', 'siliguri', 'chandigarh', 'mohali',
  'panchkula', 'ludhiana', 'amritsar', 'jalandhar', 'dehradun', 'shimla', 'srinagar', 'jammu', 'kochi', 'cochin',
  'thiruvananthapuram', 'trivandrum', 'kozhikode', 'calicut', 'thrissur', 'coimbatore', 'madurai', 'tiruchirappalli',
  'trichy', 'salem', 'vellore', 'pondicherry', 'puducherry', 'mysuru', 'mysore', 'mangaluru', 'mangalore', 'hubli',
  'belgaum', 'belagavi', 'visakhapatnam', 'vizag', 'vijayawada', 'guntur', 'tirupati', 'warangal', 'goa', 'panaji',
  'vapi', 'anand', 'bhavnagar', 'jamnagar', 'ajmer', 'bikaner', 'aligarh', 'bareilly', 'gorakhpur', 'nellore',
  'abroad', 'overseas', 'remote', 'onsite', 'on site', 'international', 'india', 'usa', 'uk', 'dubai', 'singapore',
];
const PLACE_RES = [...new Set(PLACES)].map((p) => ({ p, re: new RegExp(`\\b${p.replace(/\s+/g, '\\s+')}\\b`, 'i') }));

// Capitalized words that are form vocabulary, not company names.
const COMMON_CAPS = new Set(
  `I A An The Are Is Do Does Did Have Has Can Could Will Would Should Please What Why How When Where Which Who Whom Your You Yes No
  If In On At Of For To From With And Or Not Any Our We Us Be Been Being This That These Those Tell Describe Explain Share Briefly
  Name Email Phone Mobile Address City State Country Pin Pincode Date Year Month Day Days Current Expected Notice Period Salary
  Package CTC LPA INR Rs CGPA GPA SGPA Percentage Marks Score Class Board College University Degree Branch Graduation UG PG
  SSC HSC CBSE ICSE ISC Resume CV Cover Letter LinkedIn GitHub Portfolio Website URL Link Profile Instagram Twitter Facebook
  Google YouTube Internshala Naukri Indeed Glassdoor Referral Friend Other Others Total Experience Months Years Skills Skill
  Languages Language English Hindi Marathi Gender Male Female DOB Birth Mr Ms Mrs Full Part Time Work Mode Remote Hybrid Onsite
  Office Relocate Relocation Willing Available Availability Start Join Joining Immediately Immediate Internship Intern Job Role
  Position Company Organisation Organization Team Project Projects About Yourself Why Join Answer Question Questions Required
  Optional Select Choose Upload Attach Submit Apply Application Form Details Information Info Note Additional Comments
  Message Hear Heard Source Previous Present Last First Middle Max Min Maximum Minimum Number Count Hours Week Weekly Monthly
  Stipend Fresher Student Final Unpaid Paid AI ML Data Science Python Java SQL Machine Learning Product Manager Management
  Engineering Engineer Developer Software Analyst Analytics India Indian Monday Tuesday Wednesday Thursday Friday Saturday Sunday
  January February March April May June July August September October November December Q`.split(/\s+/),
);

function sideOf(text: string, sides: RegExp[]): string {
  return sides.map((re) => (re.test(text) ? '1' : '0')).join('');
}

function numbersIn(text: string): string[] {
  return [...text.matchAll(/\d+(?:[.,]\d+)?/g)].map((m) => m[0].replace(/,/g, '')).sort();
}

/** Old and new names of one city. */
const SAME_PLACE: Record<string, string> = {
  bangalore: 'bengaluru', madras: 'chennai', calcutta: 'kolkata', baroda: 'vadodara', allahabad: 'prayagraj', cochin: 'kochi',
  trivandrum: 'thiruvananthapuram', calicut: 'kozhikode', trichy: 'tiruchirappalli', pondicherry: 'puducherry', mysore: 'mysuru',
  mangalore: 'mangaluru', belgaum: 'belagavi', vizag: 'visakhapatnam', bombay: 'mumbai', gurgaon: 'gurugram', 'new delhi': 'delhi', 'on site': 'onsite',
};

export function placesIn(text: string): string[] {
  const found = PLACE_RES.filter(({ re }) => re.test(text)).map(({ p }) => SAME_PLACE[p] ?? p);
  return [...new Set(found)].sort();
}

/** Likely company / organisation names: capitalized words not at the start and not common form vocabulary. */
export function companyTokens(text: string): string[] {
  const out = new Set<string>();
  const sentences = text.split(/[.?!:\n]+/);
  for (const s of sentences) {
    const words = s.trim().split(/\s+/).filter(Boolean);
    words.forEach((w, i) => {
      const clean = w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
      if (i === 0 || clean.length < 2) return;
      if (!/^\p{Lu}/u.test(clean) || COMMON_CAPS.has(clean)) return;
      if (placesIn(clean).length) return;
      out.add(clean.toLowerCase());
    });
  }
  return [...out].sort();
}

const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** Rejects a bank match whose question differs from the form's question in a meaning-changing detail. */
export function guardMatch(formLabel: string, bankQuestion: string): GuardResult {
  for (const g of QUALIFIER_GROUPS) {
    const a = sideOf(formLabel, g.sides);
    const b = sideOf(bankQuestion, g.sides);
    if (a !== b && (a.includes('1') || b.includes('1'))) return { ok: false, reason: `different ${g.name}` };
  }
  const levelsA = EDUCATION_LEVELS.filter((l) => l.re.test(formLabel)).map((l) => l.name);
  const levelsB = EDUCATION_LEVELS.filter((l) => l.re.test(bankQuestion)).map((l) => l.name);
  if (!same(levelsA, levelsB)) return { ok: false, reason: 'different education level' };
  if (!same(numbersIn(formLabel), numbersIn(bankQuestion))) return { ok: false, reason: 'different numbers or years' };
  if (!same(placesIn(formLabel), placesIn(bankQuestion))) return { ok: false, reason: 'different city or place' };
  if (!same(companyTokens(formLabel), companyTokens(bankQuestion))) return { ok: false, reason: 'different company name' };
  return { ok: true };
}
