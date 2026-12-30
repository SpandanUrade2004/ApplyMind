// Shared TypeScript types (CLAUDE.md section 6). Zod mirrors live in lib/schemas.ts.
import type { FieldType } from './fieldTypes';
import type { ProviderId } from './constants';
import type { FillStatus } from './matcher';

export type { FieldType };

export type Track = 'product' | 'ai_engineering' | 'data_science' | (string & {});

export interface Bullet {
  id: string;
  text: string;
  tracks: Track[];
}

export interface EducationEntry {
  level: 'class10' | 'class12' | 'ug' | 'pg' | 'diploma';
  institution: string;
  board?: string;
  degree?: string;
  branch?: string;
  startYear?: number;
  endYear: number;
  score: { kind: 'cgpa' | 'percentage' | 'marks'; value: number; outOf: number };
}

export interface ExperienceEntry {
  id: string;
  company: string;
  title: string;
  mode?: 'remote' | 'onsite' | 'hybrid';
  start: string; // YYYY-MM
  end?: string; // YYYY-MM
  bullets: Bullet[];
  tracks: Track[];
}

export interface ProjectEntry {
  id: string;
  name: string;
  link?: string;
  tech: string[];
  bullets: Bullet[];
  tracks: Track[];
}

export interface SkillEntry {
  name: string;
  aliases: string[];
  group: string;
  tracks: Track[];
}

export type WorkMode = 'remote' | 'hybrid' | 'onsite';

export interface Profile {
  id: 'me';
  identity: {
    // NEVER sent to any LLM
    fullName: string;
    firstName: string;
    lastName: string;
    email: string;
    phone: string;
    altPhone?: string;
    dob?: string; // YYYY-MM-DD
    gender?: string;
    address?: string;
    city: string;
    state: string;
    pincode?: string;
    /** Optional: an Indian state implies India. */
    country?: string;
    /** Without it, citizenship is suggested from the country and marked for a check. */
    nationality?: string;
    linkedin?: string;
    github?: string;
    portfolio?: string;
  };
  education: EducationEntry[];
  experience: ExperienceEntry[];
  projects: ProjectEntry[];
  skills: SkillEntry[];
  certifications?: Array<{ name: string; issuer?: string; year?: number }>;
  languages?: string[];
  screeningDefaults: {
    currentCtcLpa?: number;
    expectedCtcLpa?: number;
    expectedStipendMonthlyInr?: number;
    noticePeriodDays: number; // 0 = immediate joiner
    immediateJoiner: boolean;
    preferredCities: string[];
    /** Optional so an unanswered value can stay blank until the user decides (see Decisions log). */
    willingToRelocate?: boolean;
    workModes: WorkMode[];
    availableFrom?: string; // YYYY-MM-DD
    internshipDurationMonths?: number;
    totalExperienceMonths: number;
  };
  summaryByTrack?: Record<Track, string>;
  updatedAt: number;
}

export type AnswerType = 'fixed' | 'semi_fixed' | 'open';

export interface Answer {
  id: string;
  question: string;
  fieldType: FieldType;
  embedding: number[];
  embeddingModel: string;
  answer: string;
  type: AnswerType;
  locked: boolean;
  draftOnly: boolean;
  needsConfirm: boolean;
  options?: string[];
  /** Other wordings of the same question (kept when answers are merged), each embedded with `embeddingModel`. */
  variants?: Array<{ question: string; embedding: number[] }>;
  /** Answers the user said are not duplicates of this one (ids). */
  notSameAs?: string[];
  timesUsed: number;
  lastUsed: number;
  sourceSite: string;
  createdAt: number;
  updatedAt: number;
}

export type AppStatus = 'applied' | 'assessment' | 'interview' | 'offer' | 'rejected' | 'ghosted' | 'withdrawn';

export interface Application {
  id: string;
  company: string;
  role: string;
  site: string;
  url: string;
  jdText?: string;
  appliedOn: number;
  status: AppStatus;
  matchScore?: number;
  resumeVersionId?: string;
  track?: Track;
  fieldsTotal: number;
  fieldsAutoFilled: number;
  fieldsUserEdited: number;
  fillDurationSec: number;
  notes?: string;
  followUpOn?: number;
  /** Added in the Tracker, not measured by a fill: left out of the fill-time numbers. */
  manual?: boolean;
  /** The form strip, in page order. Absent on applications from before v2.0. */
  marks?: FillStatus[];
  /** Every status with its time, oldest first, from v2.0 on. `at: 0` = set before that, time not known. */
  statusHistory?: Array<{ status: AppStatus; at: number }>;
}

export interface ResumeVersion {
  id: string;
  applicationId?: string;
  track: Track;
  jdKeywords: { matched: string[]; matchedAs: Record<string, string>; missing: string[] };
  /** A TailoredResume (read it with tailoredResumeSchema: older or restored rows may differ). */
  tailored: TailoredResume | unknown;
  pdfBlob?: Blob;
  pageCount: number;
  createdOn: number;
}

/** One bullet in the tailoring review: the original stays in use until the user accepts or edits (section 11.8). */
export interface BulletReview {
  id: string;
  entryId: string;
  where: string;
  original: string;
  /** Matched JD keywords this bullet backs up but does not say in the JD's words. */
  keywords: string[];
  /** A rewrite that passed the honesty check. */
  proposed?: string;
  /** A rewrite that failed it, shown with the reasons and never used. */
  rejected?: { text: string; problems: string[] };
  /** Why there is no rewrite. */
  note?: string;
  choice: 'original' | 'proposed' | 'edited';
  edited?: string;
  /** Short id used in the AI request; not stored. */
  requestId?: string;
}

/** The tailoring in progress for the pinned JD. */
export interface Tailoring {
  track?: Track;
  createdAt: number;
  /** Experience and project ids on this resume. */
  included: string[];
  bullets: BulletReview[];
}

/** Resume content as exported, without identity (the PDF itself has it). */
export interface TailoredResume {
  job: { company: string; role: string; url: string; score: number; jdText?: string };
  summary?: string;
  skills: Array<{ group: string; names: string[] }>;
  experience: Array<{ title: string; company: string; dates: string; mode?: string; bullets: string[] }>;
  projects: Array<{ name: string; link?: string; tech: string[]; bullets: string[] }>;
  education: Array<{ title: string; place: string; dates: string; score?: string }>;
  certifications: string[];
  languages: string[];
}

export type PromptTaskId =
  | 'classify_fields'
  | 'draft_open_answers'
  | 'answer_from_facts'
  | 'fill_form'
  | 'extract_jd'
  | 'rewrite_bullet'
  | 'parse_resume'
  | 'test_connection';

export interface RequestLogEntry {
  id: string;
  timestamp: number;
  provider: string;
  model: string;
  task: PromptTaskId;
  promptVersion: string;
  promptText: string; // AFTER redaction
  /** The form or job this was for (lib/sentLog.ts), and its name if known. Not part of what was sent. */
  form?: string;
  formName?: string;
  responseText: string;
  durationMs: number;
  ok: boolean;
  error?: string;
  /** 1-based attempt number within one call (retries and the fallback model each add one). */
  attempt?: number;
  /** HTTP status of a failed attempt, if the provider answered. */
  httpStatus?: number;
  /** Streamed requests: time until the first chunk arrived. */
  firstChunkMs?: number;
  /** A hedged request stopped because another model answered first: not a failure of this model. */
  cancelled?: boolean;
}

export interface PinnedJd {
  id: 'current';
  text: string;
  url: string;
  company?: string;
  role?: string;
  pinnedAt: number;
  source?: 'site' | 'jsonld' | 'heuristic' | 'pasted';
  /** extract_jd result; absent until the analysis has run (or when it failed: see analysisError). */
  extracted?: import('./prompts/extract_jd').ExtractJdOutput;
  analysisError?: string;
  /** Track chosen in the side panel (section 11.2). */
  track?: Track;
  tailoring?: Tailoring;
  /** Latest resume exported for this JD: linked to the application when it is logged. */
  resumeVersionId?: string;
}

export type FieldKind =
  | 'text'
  | 'email'
  | 'tel'
  | 'number'
  | 'date'
  | 'textarea'
  | 'select'
  | 'radio'
  | 'checkbox'
  | 'combobox'
  | 'file';

/** One form control found by lib/scanner.ts (section 8.1). */
export interface ScannedField {
  fieldId: string;
  kind: FieldKind;
  label: string;
  helperText?: string;
  options?: string[];
  required: boolean;
  currentValue: string;
  maxLength?: number;
  inputMode?: string;
  pattern?: string;
}

/** What is remembered for one provider (chrome.storage.local only). */
export interface ProviderSetup {
  apiKey: string;
  model: string;
  fallbackModel?: string;
}

export type Theme = 'system' | 'light' | 'dark';

export interface Settings {
  provider: ProviderId;
  model: string;
  /** Optional second model id (same provider and key), tried once when the main one is busy (429/5xx). */
  fallbackModel?: string;
  apiKey: string; // never logged
  /** Custom provider only: base URL of an OpenAI-compatible server (FreeLLMAPI, Ollama, LM Studio). */
  customBaseUrl?: string;
  /** Key, model and fallback remembered for each provider, so switching back restores them. Keys never logged. */
  perProvider?: Partial<Record<ProviderId, ProviderSetup>>;
  autoFillThreshold: number;
  suggestThreshold: number;
  llmConfidenceThreshold: number;
  enabledSites: string[];
  disabledFields: Record<string, string[]>;
  assistMode: boolean;
  zdrOnly: boolean;
  theme: Theme;
}
