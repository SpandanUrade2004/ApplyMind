// Deterministic keyword matching (section 11.4–11.5) and, from week 8, the honesty check for rewrites.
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
  ['Retrieval-Augmented Generation', 'RAG'],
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

export interface ProfileTerm {
  /** The skill as the profile names it (an alias matches, but the skill's name is shown). */
  term: string;
  /** The wording that matched (the name itself, an alias or project tech). */
  said: string;
  key: string;
}

const forTrack = (tracks: Track[], track?: Track) => !track || tracks.length === 0 || tracks.includes(track);

/** Skills, aliases and project tech the user can back up, for one track (untagged items count for every track). */
export function profileTerms(p: Profile, track?: Track): ProfileTerm[] {
  const pairs: Array<[name: string, said: string]> = [];
  for (const s of p.skills) if (forTrack(s.tracks, track)) for (const a of [s.name, ...s.aliases]) pairs.push([s.name, a]);
  for (const pr of p.projects) if (forTrack(pr.tracks, track)) for (const t of pr.tech) pairs.push([t, t]);
  const seen = new Set<string>();
  const out: ProfileTerm[] = [];
  for (const [name, said] of pairs) {
    if (!said.trim() || /\bTODO\b/.test(said) || /\bTODO\b/.test(name)) continue;
    const key = canonical(said);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ term: name.trim(), key, said: said.trim() });
  }
  return out;
}

export interface KeywordMatch {
  matched: string[];
  /** JD term → the profile skill it matched, when worded differently. */
  matchedAs: Record<string, string>;
  missing: string[];
  /** 0–100: must-have matches ×2 + nice-to-have ×1, over the maximum. */
  score: number;
}

/** Finds the profile term for a JD keyword: same skill, a synonym, or a profile skill named inside it ("SQL databases"). */
export function findTerm(keyword: string, terms: ProfileTerm[]): ProfileTerm | undefined {
  const key = canonical(keyword);
  const exact = terms.find((t) => t.key === key);
  if (exact) return exact;
  const words = ` ${normTerm(keyword)} `;
  // Whole-word containment, 2+ characters, so "Java" never matches "JavaScript" and "R" never matches "R&D".
  return terms.find((t) => {
    const n = normTerm(t.said);
    return n.length >= 2 && words.includes(` ${n} `);
  });
}

export function matchKeywords(jd: Pick<ExtractJdOutput, 'mustHave' | 'niceToHave' | 'keywords'>, terms: ProfileTerm[]): KeywordMatch {
  const out: KeywordMatch = { matched: [], matchedAs: {}, missing: [], score: 0 };
  const seen = new Set<string>();
  let got = 0;
  let max = 0;
  const weigh = (list: string[], weight: number) => {
    for (const k of list) {
      const c = canonical(k);
      if (seen.has(c)) continue;
      seen.add(c);
      const t = findTerm(k, terms);
      if (weight) max += weight;
      if (t) {
        out.matched.push(k);
        if (squash(t.term) !== squash(k)) out.matchedAs[k] = t.term;
        if (weight) got += weight;
      } else out.missing.push(k);
    }
  };
  weigh(jd.mustHave, 2);
  weigh(jd.niceToHave, 1);
  // Plain keywords only count when the JD names no must-haves or nice-to-haves.
  weigh(jd.keywords, max === 0 ? 1 : 0);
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
