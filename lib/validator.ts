// Deterministic keyword matching (section 11.4–11.5) and the honesty check for rewritten bullets (section 11.7).
import { CASE_SENSITIVE_SYNONYMS, CASE_SENSITIVE_TERMS, KNOWN_COMPANIES, KNOWN_TERMS } from './knownTerms';
import type { ExtractJdOutput } from './prompts/extract_jd';
import type { Profile, Track } from './types';

/** Groups of terms that mean the same skill. The first is the display name. */
export const SYNONYMS: string[][] = [
  ['JavaScript', 'JS', 'ECMAScript'],
  ['TypeScript', 'TS'],
  ['Machine Learning', 'ML'],
  ['Deep Learning', 'DL'],
  ['Artificial Intelligence', 'AI'],
  ['Generative AI', 'GenAI', 'Gen AI'],
  ['Large Language Models', 'LLM', 'LLMs', 'Large Language Model'],
  ['Natural Language Processing', 'NLP'],
  ['Computer Vision', 'CV'],
  ['Retrieval-Augmented Generation', 'RAG', 'Retrieval-Augmented'],
  ['Product Management', 'PM'],
  ['Product Requirements Document', 'PRD', 'PRDs'],
  ['A/B testing', 'AB testing', 'A/B tests', 'split testing', 'experimentation'],
  ['Key Performance Indicators', 'KPI', 'KPIs'],
  ['Objectives and Key Results', 'OKR', 'OKRs'],
  ['User Experience', 'UX'],
  ['User Interface', 'UI'],
  ['SQL', 'Structured Query Language'],
  ['PostgreSQL', 'Postgres'],
  ['MongoDB', 'Mongo'],
  ['Node.js', 'NodeJS', 'Node'],
  ['React', 'React.js', 'ReactJS'],
  ['Next.js', 'NextJS'],
  ['scikit-learn', 'sklearn', 'scikit learn'],
  ['TensorFlow', 'TF'],
  ['PyTorch', 'Torch'],
  ['Hugging Face', 'HuggingFace', 'Transformers'],
  ['Amazon Web Services', 'AWS'],
  ['Google Cloud Platform', 'GCP', 'Google Cloud'],
  ['Microsoft Azure', 'Azure'],
  ['Continuous Integration', 'CI', 'CI/CD'],
  ['Exploratory Data Analysis', 'EDA'],
  ['Data Visualization', 'Data Visualisation', 'Dataviz'],
  ['Microsoft Excel', 'Excel', 'MS Excel', 'Spreadsheets'],
  ['Power BI', 'PowerBI'],
  ['REST APIs', 'REST', 'RESTful APIs', 'REST API', 'APIs', 'API'],
  ['Git', 'GitHub', 'Version control'],
  ['Prompt Engineering', 'Prompting'],
  ['Statistics', 'Statistical analysis', 'Stats'],
];

/** lowercase, punctuation to spaces; keeps + and # (C++, C#). "Node.js" → "node js", "A/B" → "a b". */
export function normTerm(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9+#]+/g, ' ').trim();
}
const squash = (s: string) => normTerm(s).replace(/ /g, '');

const GROUP = new Map<string, number>();
SYNONYMS.forEach((g, i) => g.forEach((t) => GROUP.set(squash(t), i)));

/** Same group id for synonyms; otherwise the squashed term itself. */
export function canonical(term: string): string {
  const g = GROUP.get(squash(term));
  return g === undefined ? squash(term) : `#${g}`;
}

/**
 * Wordings that count as the same skill for the match score, but are not the same claim: knowing version control does
 * not mean GitHub was used. The honesty check keeps each of these apart from the rest of its group.
 */
const SEPARATE_CLAIMS: string[][] = [['Version control'], ['CI/CD'], ['experimentation'], ['APIs', 'API']];
const CLAIM_GROUPS: string[][] = (() => {
  const apart = new Set(SEPARATE_CLAIMS.flat().map(squash));
  return [...SYNONYMS.map((g) => g.filter((t) => !apart.has(squash(t)))), ...SEPARATE_CLAIMS];
})();
const CLAIM_GROUP = new Map(CLAIM_GROUPS.flatMap((g, i) => g.map((t) => [squash(t), i] as const)));

/** Like `canonical`, for the honesty check: only wordings that claim the same thing share an id. */
export function claimId(term: string): string {
  const g = CLAIM_GROUP.get(squash(term));
  return g === undefined ? squash(term) : `#${g}`;
}

const displayName = (term: string) => {
  const g = CLAIM_GROUP.get(squash(term));
  return g === undefined ? term : CLAIM_GROUPS[g]![0]!;
};

export interface ProfileTerm {
  /** The skill as the profile names it (an alias matches, but the skill's name is shown). */
  term: string;
  /** The wording that matched (the name itself, an alias or project tech). */
  said: string;
  key: string;
}

export const forTrack = (tracks: Track[], track?: Track) => !track || tracks.length === 0 || tracks.includes(track);

/**
 * Skills, aliases, project tech and skills named in experience or project bullets, for one track (untagged items count
 * for every track). A skill found only in a bullet is shown by its full name: "retrieval-augmented" → "Retrieval-Augmented Generation".
 */
export function profileTerms(p: Profile, track?: Track): ProfileTerm[] {
  const pairs: Array<[name: string, said: string]> = [];
  for (const s of p.skills) if (forTrack(s.tracks, track)) for (const a of [s.name, ...s.aliases]) pairs.push([s.name, a]);
  for (const pr of p.projects) if (forTrack(pr.tracks, track)) for (const t of pr.tech) pairs.push([t, t]);
  for (const e of [...p.experience, ...p.projects]) {
    if (!forTrack(e.tracks, track)) continue;
    for (const b of e.bullets) {
      if (!forTrack(b.tracks, track) || /\bTODO\b/.test(b.text)) continue;
      for (const said of skillsIn(b.text, [], claimId).values()) pairs.push([displayName(said), said]);
    }
  }
  const seen = new Set<string>();
  const out: ProfileTerm[] = [];
  for (const [name, said] of pairs) {
    if (!said.trim() || /\bTODO\b/.test(said) || /\bTODO\b/.test(name)) continue;
    if (seen.has(claimId(said))) continue;
    seen.add(claimId(said));
    out.push({ term: name.trim(), key: canonical(said), said: said.trim() });
  }
  return out;
}

/** One part of the score: what the JD requires, what it would like, or (when it says neither) its plain keywords. */
export interface MatchGroup {
  kind: 'required' | 'nice' | 'keywords';
  /** Points per term; 0 = shown but not counted. */
  points: number;
  matched: string[];
  missing: string[];
}

export interface KeywordMatch {
  matched: string[];
  /** JD term → the profile skill it matched, when worded differently. */
  matchedAs: Record<string, string>;
  missing: string[];
  /** 0–100: must-have matches ×2 + nice-to-have ×1, over the maximum. */
  score: number;
  /** The same terms by part, to show how the score was worked out. Empty parts are left out. */
  groups: MatchGroup[];
}

/** Finds the profile term for a JD keyword: same skill, a synonym, or a profile skill named inside it ("SQL databases"). */
export function findTerm(keyword: string, terms: ProfileTerm[]): ProfileTerm | undefined {
  const key = canonical(keyword);
  const exact = terms.find((t) => t.key === key);
  if (exact) return exact;
  const words = ` ${normTerm(keyword)} `;
  // Whole-word containment, 2+ characters, so "Java" never matches "JavaScript" and "R" never matches "R&D".
  const inside = terms.find((t) => {
    const n = normTerm(t.said);
    return n.length >= 2 && words.includes(` ${n} `);
  });
  if (inside) return inside;
  // Worded differently inside a longer phrase ("RAG pipelines"): every skill the phrase names must be backed, so
  // "GitHub Actions" is not covered by Git.
  const named = [...skillsIn(keyword).keys()].map((k) => terms.find((t) => t.key === k));
  return named.every(Boolean) ? named[0] : undefined;
}

export function matchKeywords(jd: Pick<ExtractJdOutput, 'mustHave' | 'niceToHave' | 'keywords'>, terms: ProfileTerm[]): KeywordMatch {
  const out: KeywordMatch = { matched: [], matchedAs: {}, missing: [], score: 0, groups: [] };
  const seen = new Set<string>();
  let got = 0;
  let max = 0;
  const weigh = (kind: MatchGroup['kind'], list: string[], weight: number) => {
    const group: MatchGroup = { kind, points: weight, matched: [], missing: [] };
    for (const k of list) {
      const c = canonical(k);
      if (seen.has(c)) continue;
      seen.add(c);
      const t = findTerm(k, terms);
      if (weight) max += weight;
      if (t) {
        out.matched.push(k);
        group.matched.push(k);
        if (squash(t.term) !== squash(k)) out.matchedAs[k] = t.term;
        if (weight) got += weight;
      } else {
        out.missing.push(k);
        group.missing.push(k);
      }
    }
    if (group.matched.length || group.missing.length) out.groups.push(group);
  };
  weigh('required', jd.mustHave, 2);
  weigh('nice', jd.niceToHave, 1);
  // Plain keywords only count when the JD names no must-haves or nice-to-haves.
  weigh('keywords', jd.keywords, max === 0 ? 1 : 0);
  out.score = max ? Math.round((got / max) * 100) : 0;
  return out;
}

const TRACK_HINTS: Array<[Track, RegExp]> = [
  ['product', /\b(product|apm|pm\b|program manager|business analyst|growth)/i],
  ['ai_engineering', /\b(ai|ml|machine learning|genai|llm|nlp|deep learning|computer vision|ai engineer|mlops)\b/i],
  ['data_science', /\b(data scien|data analy|analytics|statistic|bi\b|business intelligence|data engineer)/i],
];

/** A starting guess for the track from the role (then the skills); the user can change it. */
export function guessTrack(jd: Pick<ExtractJdOutput, 'role' | 'mustHave'>): Track | undefined {
  for (const text of [jd.role ?? '', jd.mustHave.join(' ')]) {
    for (const [track, re] of TRACK_HINTS) if (re.test(text)) return track;
  }
  return undefined;
}

/** Short, company-free JD summary for drafts (drafts write {COMPANY} themselves). */
export function jdSummary(jd: ExtractJdOutput): string {
  const parts = [
    jd.role ? `Role: ${jd.role}${jd.seniority ? ` (${jd.seniority})` : ''}.` : '',
    jd.mustHave.length ? `Requires: ${jd.mustHave.join(', ')}.` : '',
    jd.niceToHave.length ? `Nice to have: ${jd.niceToHave.join(', ')}.` : '',
    jd.location ? `Location: ${jd.location}.` : '',
  ];
  return parts.filter(Boolean).join(' ');
}

// ---------- Honesty check for rewrites (section 11.7) ----------

/** Rewrites may be at most this much longer than the original (section 9.2). */
export const LENGTH_BUDGET = 1.1;
export const maxCharsFor = (original: string) => Math.floor(original.length * LENGTH_BUDGET);

const NUMBER_WORDS: Record<string, string> = {
  two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9', ten: '10', eleven: '11', twelve: '12',
  dozen: '12', dozens: '12', hundred: '100', hundreds: '100', thousand: '1000', thousands: '1000', million: '1000000', millions: '1000000',
  twice: '2x', double: '2x', doubled: '2x', doubling: '2x', triple: '3x', tripled: '3x', tripling: '3x', half: '50%', halved: '50%', halving: '50%',
};
const SCALE: Record<string, number> = {
  k: 1e3, thousand: 1e3, m: 1e6, mn: 1e6, million: 1e6, b: 1e9, bn: 1e9, billion: 1e9, lakh: 1e5, lakhs: 1e5, lac: 1e5, lacs: 1e5, cr: 1e7, crore: 1e7, crores: 1e7,
};
const NUMBER_RE =
  /(?<![A-Za-z0-9.])(\d+(?:,\d+)*(?:\.\d+)?)(?:\s?(%|percent\b|per\s?cent\b)|\s?(x|times)\b|\s?(k|thousand|mn|million|m|bn|billion|b|lakhs?|lacs?|crores?|cr)\b)?(\+)?/gi;

/** Numbers in one form: 1,000 = 1k = "1000"; 10 lakh = "1000000"; "20 percent" = "20%"; "50+" keeps its plus. */
export function numbersIn(text: string): string[] {
  const out: string[] = [];
  const rest = text.replace(NUMBER_RE, (_all, digits: string, pct?: string, times?: string, scale?: string, plus?: string) => {
    const n = Number(digits.replace(/,/g, '')) * (scale ? SCALE[scale.toLowerCase()]! : 1);
    const value = String(Number(n.toPrecision(12)));
    out.push(`${value}${pct ? '%' : times ? 'x' : ''}${plus ? '+' : ''}`);
    return ' ';
  });
  for (const w of rest.toLowerCase().match(/[a-z]+/g) ?? []) if (NUMBER_WORDS[w]) out.push(NUMBER_WORDS[w]);
  return out;
}

const SURFACES: Array<{ said: string; norm: string; exact?: RegExp }> = (() => {
  const re = (t: string) => new RegExp(`(?<![A-Za-z0-9&])${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9&+#])`);
  return [
    ...KNOWN_TERMS.map((said) => ({ said, norm: normTerm(said) })),
    ...CASE_SENSITIVE_TERMS.map((said) => ({ said, norm: normTerm(said), exact: re(said) })),
    ...SYNONYMS.flat().map((said) => ({ said, norm: normTerm(said), ...(CASE_SENSITIVE_SYNONYMS.has(said) ? { exact: re(said) } : {}) })),
  ];
})();

const hasPhrase = (normText: string, norm: string) => norm !== '' && ` ${normText} `.includes(` ${norm} `);

/**
 * Known skills and tools named in a text, plus the given extra terms (e.g. the profile's own). Keyed by `canonical`
 * for matching, or by `claimId` for the honesty check.
 */
export function skillsIn(text: string, extra: string[] = [], id: (term: string) => string = canonical): Map<string, string> {
  const n = normTerm(text);
  const out = new Map<string, string>();
  const add = (said: string) => out.set(id(said), out.get(id(said)) ?? said);
  for (const s of SURFACES) if (s.exact ? s.exact.test(text) : hasPhrase(n, s.norm)) add(s.said);
  for (const t of extra) if (normTerm(t).length >= 2 && hasPhrase(n, normTerm(t))) add(t);
  return out;
}

/** Claims of seniority or merit a rewrite may not add on its own. */
const CLAIM_RE = /\b(led|leading|leadership|managed|managing|mentored|supervised|headed|spearheaded|directed|owned|founded|award\w*|winning|expert\w*|senior|industry-leading|world-class|best-in-class|cutting-edge)\b/gi;

/** "Assisted with", "helped", "supported": someone else owned the work. */
const HELPED_RE = /\b(?:assisted|helped|supported)\b/i;
/** Words that claim the work itself, with the stem that shows the original spoke of the same work. */
const OWNED: Array<{ said: RegExp; past: RegExp; stem: RegExp }> = [
  { said: /\b(?:built|building)\b/i, past: /\bbuilt\b/i, stem: /\bbuil[dt]/i },
  { said: /\b(?:designed|designing)\b/i, past: /\bdesigned\b/i, stem: /\bdesign/i },
  { said: /\b(?:architected|architecting)\b/i, past: /\barchitected\b/i, stem: /\barchitect/i },
  { said: /\b(?:drove|driving)\b/i, past: /\bdrove\b/i, stem: /\bdr(?:ov|iv)/i },
];

/**
 * Turning help into ownership: "Helped build a dashboard" must not become "Built a dashboard". A bullet that itself
 * says both ("Supported 40 users and built a dashboard") may keep both, in the same order.
 */
function takenCredit(original: string, rewrite: string): string[] {
  const helped = original.search(HELPED_RE);
  if (helped < 0) return [];
  const helpedNow = rewrite.search(HELPED_RE);
  return OWNED.flatMap(({ said, past, stem }) => {
    const m = said.exec(rewrite);
    if (!m) return [];
    const was = original.search(past.test(m[0]) ? past : stem);
    const kept = was >= 0 && (was < helped ? helpedNow < 0 || m.index < helpedNow : helpedNow >= 0 && helpedNow < m.index);
    return kept ? [] : [m[0].toLowerCase()];
  });
}

export interface RewriteCheck {
  original: string;
  rewrite: string;
  /** What backs this bullet up besides its own text: project tech, project name, company, job title. */
  facts: string[];
  /** Skill names and aliases anywhere in the profile, to tell "not in your profile" from "not in this bullet". */
  profileSkills: string[];
  /** Words that must not appear: skills the profile lacks and the hiring company's name. */
  forbidden: string[];
  maxChars: number;
}

/** Why a rewrite is not honest or too long; empty = accepted. Every check compares with this bullet's own facts. */
export function rewriteProblems(c: RewriteCheck): string[] {
  const problems: string[] = [];
  const text = c.rewrite.trim();
  if (!text) return ['the rewrite is empty'];
  if (/[\r\n]/.test(text)) problems.push('it must be one line');
  if (/\{[A-Z]+\}/.test(text)) problems.push('it contains a placeholder');
  if (text.length > c.maxChars) problems.push(`${text.length} characters, the limit is ${c.maxChars}`);

  const support = [c.original, ...c.facts].join(' . ');
  const okSkills = skillsIn(support, c.profileSkills, claimId);
  const inProfile = new Set(c.profileSkills.map(claimId));
  const flagged = new Set<string>();
  for (const [key, said] of skillsIn(text, c.profileSkills, claimId)) {
    if (okSkills.has(key)) continue;
    flagged.add(normTerm(said));
    problems.push(inProfile.has(key) ? `adds "${said}", which this item does not mention` : `adds "${said}", which is not in your profile`);
  }

  const n = normTerm(text);
  const nOriginal = normTerm(support);
  for (const f of c.forbidden) {
    const t = normTerm(f);
    if (hasPhrase(n, t) && !hasPhrase(nOriginal, t) && !okSkills.has(claimId(f)) && !flagged.has(t)) {
      flagged.add(t);
      problems.push(`adds "${f}", which is not in your profile`);
    }
  }

  const okNumbers = new Set(numbersIn(support));
  for (const x of new Set(numbersIn(text))) {
    // Dropping a "+" understates and is fine; adding one inflates.
    if (!okNumbers.has(x) && !okNumbers.has(`${x}+`)) problems.push(`adds the number ${x}, which is not in the original`);
  }

  const okClaims = new Set((support.match(CLAIM_RE) ?? []).map((w) => w.toLowerCase()));
  for (const w of new Set((text.match(CLAIM_RE) ?? []).map((x) => x.toLowerCase()))) if (!okClaims.has(w)) problems.push(`adds the claim "${w}"`);
  for (const w of takenCredit(c.original, text)) problems.push(`says "${w}", but the original says you ${HELPED_RE.exec(c.original)![0].toLowerCase()}`);

  // Any other new name (an employer, a product, a tool no list knows): capitalised mid-sentence, or oddly cased anywhere.
  const okWords = new Set(nOriginal.split(' '));
  // A supported skill may be written out or shortened: "ML" ↔ "Machine Learning".
  for (const g of CLAIM_GROUPS) if (okSkills.has(claimId(g[0]!))) for (const t of g) for (const w of normTerm(t).split(' ')) okWords.add(w);
  const known = (w: string) => okWords.has(w) || okWords.has(`${w}s`) || (w.endsWith('s') && okWords.has(w.slice(0, -1)));
  const companies = new Set(KNOWN_COMPANIES.map(normTerm));
  const reported = [...flagged].flatMap((f) => f.split(' '));
  for (const m of text.matchAll(/[A-Za-z][A-Za-z0-9+#]*/g)) {
    const w = m[0];
    const low = normTerm(w);
    if (known(low) || reported.includes(low)) continue;
    const before = text.slice(0, m.index).trimEnd();
    const starts = before === '' || /[.!?:;]$/.test(before);
    const oddCase = /[A-Z0-9]/.test(w.slice(1));
    if (oddCase || (/^[A-Z]/.test(w) && (!starts || companies.has(low)))) {
      reported.push(low);
      problems.push(`adds the name "${w}"`);
    }
  }
  return problems;
}

// ---------- Honesty check for drafted answers ----------

/** Ordinary phrases that only look like a claim or a number. */
const IDIOMS = /\b(?:led|leading) to\b|\bdouble[- ]check\w*/gi;
/** One claim in different tenses is the same claim: a draft is prose, not a reworded bullet. */
const claimKey = (w: string) => w.toLowerCase().replace(/^lead(?:ing|ership)$/, 'led').replace(/^managing$/, 'managed').replace(/^expert\w*$/, 'expert').replace(/^award\w*$/, 'award');

export interface DraftCheck {
  text: string;
  question: string;
  /** The facts that were sent. */
  facts: string[];
  /** Everything the profile backs up, to tell "not in your profile" from "not in the facts for this question". */
  backed?: string[];
  /** Job text: may name the hiring company, but never backs up a skill, number or claim. */
  jdSummary?: string;
}

/** Skills, numbers, claims and well-known employers in a draft that neither the facts nor the question state; empty = accepted. */
export function draftProblems(c: DraftCheck): string[] {
  const problems: string[] = [];
  const backed = c.backed ?? [];
  const text = c.text.replace(IDIOMS, ' ');
  const support = [c.question, ...c.facts].join(' . ');

  const okSkills = skillsIn(support, backed, claimId);
  const inProfile = new Set(backed.map(claimId));
  for (const [key, said] of skillsIn(text, backed, claimId)) {
    if (!okSkills.has(key)) problems.push(`it names "${said}", which is not in ${inProfile.has(key) ? 'the facts used for this question' : 'your profile'}`);
  }

  const okNumbers = new Set(numbersIn(support));
  for (const x of new Set(numbersIn(text))) {
    if (!okNumbers.has(x) && !okNumbers.has(`${x}+`)) problems.push(`it states the number ${x}, which is not in your facts`);
  }

  const okClaims = new Set((support.match(CLAIM_RE) ?? []).map(claimKey));
  for (const w of new Set((text.match(CLAIM_RE) ?? []).map((x) => x.toLowerCase()))) {
    if (!okClaims.has(claimKey(w))) problems.push(`it claims "${w}", which your facts do not say`);
  }

  // A draft may say "I built" only if some fact says so by itself; a fact that says "helped" does not.
  const helped = c.facts.find((f) => HELPED_RE.test(f));
  if (helped) {
    for (const { past } of OWNED) {
      const said = past.exec(text)?.[0].toLowerCase();
      if (said && c.facts.every((f) => takenCredit(f, said).length || !past.test(f))) problems.push(`it says "${said}", but your facts say you ${HELPED_RE.exec(helped)![0].toLowerCase()}`);
    }
  }

  const okNames = ` ${normTerm(`${support} ${c.jdSummary ?? ''}`)} `;
  for (const name of KNOWN_COMPANIES) {
    if (new RegExp(`\\b${name}\\b`).test(text) && !okNames.includes(` ${normTerm(name)} `) && !problems.some((p) => p.includes(name))) {
      problems.push(`it names ${name}, which is not in your facts`);
    }
  }
  return problems;
}
