// The one place that turns internal names into the words people read. Screens never print an internal name.
import type { Answer, AppStatus, EducationEntry, PromptTaskId, WorkMode } from './types';
import type { FieldType } from './fieldTypes';
import type { FillDecision, FillStatus } from './matcher';

const ACRONYMS: Record<string, string> = { ai: 'AI', ml: 'ML', ctc: 'CTC', cgpa: 'CGPA', ug: 'UG', pg: 'PG', url: 'URL', id: 'ID', linkedin: 'LinkedIn', github: 'GitHub' };

/** `ai_engineering` → "AI engineering", `expectedCtcLpa` → "Expected CTC lpa". The fallback for names not listed below. */
export function plain(name: string): string {
  const words = name
    .replace(/([a-z])([A-Z0-9])/g, '$1 $2')
    .replace(/[_\s]+/g, ' ')
    .trim()
    .toLowerCase()
    .split(' ')
    .map((w) => ACRONYMS[w] ?? w);
  const text = words.join(' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export const trackLabel = (track: string): string => plain(track);
export const statusLabel = (status: AppStatus): string => plain(status);

/** A field's state, said about one field. */
export const FILL_STATUS_ONE: Record<FillStatus, string> = {
  needs_you: 'needs you',
  suggested: 'check it',
  filled: 'filled',
  skipped: 'left as is',
};

/** Where a value came from, unless the note says it already. */
export function sourceLabel(d: Pick<FillDecision, 'source' | 'confidence' | 'note'>): string {
  if (/^(AI|answer bank|from your profile)/i.test(d.note ?? '')) return '';
  const name = { ai: 'AI', bank: 'answer bank', profile: 'profile', none: '' }[d.source];
  return name && `${name}${d.confidence !== undefined ? ` ${d.confidence.toFixed(2)}` : ''}`;
}

const FIELD_LABELS: Partial<Record<FieldType, string>> = {
  dob: 'Date of birth',
  alt_phone: 'Alternate phone',
  resume_upload: 'Resume file',
  cover_letter_upload: 'Cover letter file',
  ug_cgpa: 'Degree CGPA',
  ug_percentage: 'Degree percentage',
  class10_score: 'Class 10 score',
  class10_board: 'Class 10 board',
  class10_year: 'Class 10 year',
  class12_score: 'Class 12 score',
  class12_board: 'Class 12 board',
  class12_year: 'Class 12 year',
  relocate_to_city: 'Relocate to a city',
  how_heard: 'How you heard about it',
  consent_checkbox: 'Consent',
  yes_no_generic: 'Yes or no question',
  why_company: 'Why this company',
  why_role: 'Why this role',
  other_open: 'Open question',
  unknown: 'Other question',
};
export const fieldTypeLabel = (type: FieldType): string => FIELD_LABELS[type] ?? plain(type);

const LEVELS: Record<EducationEntry['level'], string> = {
  class10: 'Class 10',
  class12: 'Class 12',
  diploma: 'Diploma',
  ug: 'Bachelor’s degree',
  pg: 'Master’s degree',
};
export const educationLevelLabel = (level: EducationEntry['level']): string => LEVELS[level];

const MODES: Record<WorkMode, string> = { remote: 'Remote', hybrid: 'Hybrid', onsite: 'On-site' };
export const workModeLabel = (mode: WorkMode): string => MODES[mode];

/** `2026-01` → "Jan 2026". */
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function monthYear(ym: string): string {
  const m = /^(\d{4})-(\d{2})/.exec(ym);
  return m ? `${MONTHS[Number(m[2]) - 1] ?? ''} ${m[1]}`.trim() : ym;
}

const ANSWER_TYPES: Record<Answer['type'], string> = { fixed: 'Always the same', semi_fixed: 'Can change', open: 'Written answer' };
export const answerTypeLabel = (type: Answer['type']): string => ANSWER_TYPES[type];

const TASKS: Record<PromptTaskId, string> = {
  classify_fields: 'Sorting questions',
  draft_open_answers: 'Drafting an answer',
  answer_from_facts: 'Answering from your profile',
  fill_form: 'Filling a form',
  extract_jd: 'Reading a job description',
  rewrite_bullet: 'Rewording resume bullets',
  parse_resume: 'Reading a resume',
  test_connection: 'Connection test',
};
export const taskLabel = (task: PromptTaskId): string => TASKS[task];

const SECTIONS: Record<string, string> = {
  identity: 'Contact',
  education: 'Education',
  experience: 'Experience',
  projects: 'Project',
  skills: 'Skill',
  certifications: 'Certification',
  languages: 'Language',
  screeningDefaults: 'Job preferences',
  summaryByTrack: 'Summary',
};
const PROFILE_FIELDS: Record<string, string> = {
  dob: 'date of birth',
  altPhone: 'alternate phone',
  expectedCtcLpa: 'expected CTC',
  currentCtcLpa: 'current CTC',
  expectedStipendMonthlyInr: 'expected monthly stipend',
  willingToRelocate: 'willing to relocate',
};

/** `projects[0].bullets[1].text` → "Project 1, bullet 2"; what findProfileTodos lists. */
export function profilePathLabel(path: string): string {
  if (path.includes('(')) return path.charAt(0).toUpperCase() + path.slice(1); // already a sentence
  const [head = '', ...rest] = path.split('.');
  const section = /^(\w+)(?:\[(\d+)\])?(.*)$/.exec(head);
  if (!section || !(section[1]! in SECTIONS)) return path;
  const first = `${SECTIONS[section[1]!]}${section[2] ? ` ${Number(section[2]) + 1}` : ''}${section[3] ?? ''}`;
  const parts = rest
    .filter((p) => p !== 'text')
    .map((p) => {
      const m = /^(\w+)\[(\d+)\]$/.exec(p);
      if (m) return `${plain(m[1]!).toLowerCase().replace(/s$/, '')} ${Number(m[2]) + 1}`;
      const known = PROFILE_FIELDS[p];
      if (known) return known;
      const words = plain(p);
      return /^[A-Z][a-z]/.test(words) && !/^(LinkedIn|GitHub)/.test(words) ? words.charAt(0).toLowerCase() + words.slice(1) : words;
    });
  return section[1] === 'summaryByTrack' ? `Summary for ${rest.map(plain).join(' ')}` : [first, ...parts].join(', ');
}
