// Shared TypeScript types (CLAUDE.md section 6). Zod mirrors live in lib/schemas.ts.
import type { FieldType } from './fieldTypes';
import type { ProviderId } from './constants';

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
}

export interface ResumeVersion {
  id: string;
  applicationId?: string;
  track: Track;
  jdKeywords: { matched: string[]; matchedAs: Record<string, string>; missing: string[] };
  tailored: Profile['experience'] | unknown;
  pdfBlob?: Blob;
  pageCount: number;
  createdOn: number;
}

export type PromptTaskId =
  | 'classify_fields'
  | 'draft_open_answers'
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
}
