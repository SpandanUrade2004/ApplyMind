// Zod schemas for every stored record (section 6). `satisfies` keeps them in step with lib/types.ts.
import { z } from 'zod';
import { extractJdOutputSchema } from './prompts/extract_jd';
import { DEFAULT_THRESHOLDS, PROVIDER_LABELS, type ProviderId, DEFAULT_CUSTOM_BASE_URL } from './constants';
import { FIELD_TYPES } from './fieldTypes';
import type {
  Answer,
  Application,
  Profile,
  RequestLogEntry,
  ResumeVersion,
  PinnedJd,
  Settings, TailoredResume, Tailoring
} from './types';

const yearMonth = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM');
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const trackSchema = z.string().min(1);

export const bulletSchema = z.object({
  id: z.string().min(1),
  text: z.string(),
  tracks: z.array(trackSchema),
});

export const educationSchema = z.object({
  level: z.enum(['class10', 'class12', 'ug', 'pg', 'diploma']),
  institution: z.string().min(1),
  board: z.string().optional(),
  degree: z.string().optional(),
  branch: z.string().optional(),
  startYear: z.number().int().optional(),
  endYear: z.number().int(),
  score: z.object({
    kind: z.enum(['cgpa', 'percentage', 'marks']),
    value: z.number().nonnegative(),
    outOf: z.number().positive(),
  }),
});

export const experienceSchema = z.object({
  id: z.string().min(1),
  company: z.string().min(1),
  title: z.string().min(1),
  mode: z.enum(['remote', 'onsite', 'hybrid']).optional(),
  start: yearMonth,
  end: yearMonth.optional(),
  bullets: z.array(bulletSchema),
  tracks: z.array(trackSchema),
});

export const projectSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  link: z.string().optional(),
  tech: z.array(z.string()),
  bullets: z.array(bulletSchema),
  tracks: z.array(trackSchema),
});

export const skillSchema = z.object({
  name: z.string().min(1),
  aliases: z.array(z.string()),
  group: z.string(),
  tracks: z.array(trackSchema),
});

/** Identity values are plain strings on purpose: "TODO" placeholders must import (section 17). */
export const identitySchema = z.object({
  fullName: z.string().min(1),
  firstName: z.string().min(1),
  lastName: z.string(),
  email: z.string(),
  phone: z.string(),
  altPhone: z.string().optional(),
  dob: isoDate.optional(),
  gender: z.string().optional(),
  address: z.string().optional(),
  city: z.string(),
  state: z.string(),
  pincode: z.string().optional(),
  country: z.string().optional(),
  nationality: z.string().optional(),
  linkedin: z.string().optional(),
  github: z.string().optional(),
  portfolio: z.string().optional(),
});

export const screeningDefaultsSchema = z.object({
  currentCtcLpa: z.number().nonnegative().optional(),
  expectedCtcLpa: z.number().nonnegative().optional(),
  expectedStipendMonthlyInr: z.number().nonnegative().optional(),
  noticePeriodDays: z.number().int().nonnegative(),
  immediateJoiner: z.boolean(),
  preferredCities: z.array(z.string()),
  willingToRelocate: z.boolean().optional(),
  workModes: z.array(z.enum(['remote', 'hybrid', 'onsite'])),
  availableFrom: isoDate.optional(),
  internshipDurationMonths: z.number().int().nonnegative().optional(),
  totalExperienceMonths: z.number().int().nonnegative(),
});

export const profileSchema = z.object({
  id: z.literal('me'),
  identity: identitySchema,
  education: z.array(educationSchema),
  experience: z.array(experienceSchema),
  projects: z.array(projectSchema),
  skills: z.array(skillSchema),
  certifications: z
    .array(z.object({ name: z.string(), issuer: z.string().optional(), year: z.number().int().optional() }))
    .optional(),
  languages: z.array(z.string()).optional(),
  screeningDefaults: screeningDefaultsSchema,
  summaryByTrack: z.record(z.string(), z.string()).optional(),
  updatedAt: z.number(),
}) satisfies z.ZodType<Profile>;

/** What an imported JSON file may look like: id/updatedAt are filled in on import. */
export const profileImportSchema = profileSchema.extend({
  id: z.literal('me').default('me'),
  updatedAt: z.number().default(() => Date.now()),
});

export const fieldTypeSchema = z.enum(FIELD_TYPES);

export const answerSchema = z.object({
  id: z.string(),
  question: z.string(),
  fieldType: fieldTypeSchema,
  embedding: z.array(z.number()),
  embeddingModel: z.string(),
  answer: z.string(),
  type: z.enum(['fixed', 'semi_fixed', 'open']),
  locked: z.boolean(),
  draftOnly: z.boolean(),
  needsConfirm: z.boolean(),
  options: z.array(z.string()).optional(),
  variants: z.array(z.object({ question: z.string(), embedding: z.array(z.number()) })).optional(),
  notSameAs: z.array(z.string()).optional(),
  timesUsed: z.number().int().nonnegative(),
  lastUsed: z.number(),
  sourceSite: z.string(),
  createdAt: z.number(),
  updatedAt: z.number(),
}) satisfies z.ZodType<Answer>;

export const appStatusSchema = z.enum(['applied', 'assessment', 'interview', 'offer', 'rejected', 'ghosted', 'withdrawn']);

export const applicationSchema = z.object({
  id: z.string(),
  company: z.string(),
  role: z.string(),
  site: z.string(),
  url: z.string(),
  jdText: z.string().optional(),
  appliedOn: z.number(),
  status: appStatusSchema,
  matchScore: z.number().min(0).max(100).optional(),
  resumeVersionId: z.string().optional(),
  track: trackSchema.optional(),
  fieldsTotal: z.number().int().nonnegative(),
  fieldsAutoFilled: z.number().int().nonnegative(),
  fieldsUserEdited: z.number().int().nonnegative(),
  fillDurationSec: z.number().nonnegative(),
  notes: z.string().optional(),
  followUpOn: z.number().optional(),
  manual: z.boolean().optional(),
  marks: z.array(z.enum(['filled', 'suggested', 'needs_you', 'skipped'])).optional(),
  statusHistory: z.array(z.object({ status: appStatusSchema, at: z.number() })).optional(),
}) satisfies z.ZodType<Application>;

export const resumeVersionSchema = z.object({
  id: z.string(),
  applicationId: z.string().optional(),
  track: trackSchema,
  jdKeywords: z.object({
    matched: z.array(z.string()),
    matchedAs: z.record(z.string(), z.string()),
    missing: z.array(z.string()),
  }),
  tailored: z.unknown(),
  pdfBlob: z.instanceof(Blob).optional(),
  pageCount: z.number().int().nonnegative(),
  createdOn: z.number(),
}) satisfies z.ZodType<ResumeVersion>;

const strings = z.array(z.string());
export const tailoredResumeSchema = z.object({
  job: z.object({ company: z.string(), role: z.string(), url: z.string(), score: z.number(), jdText: z.string().optional() }),
  summary: z.string().optional(),
  skills: z.array(z.object({ group: z.string(), names: strings })),
  experience: z.array(z.object({ title: z.string(), company: z.string(), dates: z.string(), mode: z.string().optional(), bullets: strings })),
  projects: z.array(z.object({ name: z.string(), link: z.string().optional(), tech: strings, bullets: strings })),
  education: z.array(z.object({ title: z.string(), place: z.string(), dates: z.string(), score: z.string().optional() })),
  certifications: strings,
  languages: strings,
}) satisfies z.ZodType<TailoredResume>;

export const tailoringSchema = z.object({
  track: trackSchema.optional(),
  createdAt: z.number(),
  included: strings,
  bullets: z.array(
    z.object({
      id: z.string(),
      entryId: z.string(),
      where: z.string(),
      original: z.string(),
      keywords: strings,
      proposed: z.string().optional(),
      rejected: z.object({ text: z.string(), problems: strings }).optional(),
      note: z.string().optional(),
      choice: z.enum(['original', 'proposed', 'edited']),
      edited: z.string().optional(),
    }),
  ),
}) satisfies z.ZodType<Tailoring>;

export const promptTaskIdSchema = z.enum([
  'classify_fields',
  'draft_open_answers',
  'answer_from_facts',
  'fill_form',
  'extract_jd',
  'rewrite_bullet',
  'parse_resume',
  'test_connection',
]);

export const requestLogEntrySchema = z.object({
  id: z.string(),
  timestamp: z.number(),
  provider: z.string(),
  model: z.string(),
  task: promptTaskIdSchema,
  promptVersion: z.string(),
  promptText: z.string(),
  form: z.string().optional(),
  formName: z.string().optional(),
  responseText: z.string(),
  durationMs: z.number(),
  ok: z.boolean(),
  error: z.string().optional(),
  attempt: z.number().int().positive().optional(),
  httpStatus: z.number().int().optional(),
  firstChunkMs: z.number().nonnegative().optional(),
  cancelled: z.boolean().optional(),
}) satisfies z.ZodType<RequestLogEntry>;

export const pinnedJdSchema = z.object({
  id: z.literal('current'),
  text: z.string(),
  url: z.string(),
  company: z.string().optional(),
  role: z.string().optional(),
  pinnedAt: z.number(),
  source: z.enum(['site', 'jsonld', 'heuristic', 'pasted']).optional(),
  extracted: extractJdOutputSchema.optional(),
  analysisError: z.string().optional(),
  track: trackSchema.optional(),
  tailoring: tailoringSchema.optional(),
  resumeVersionId: z.string().optional(),
}) satisfies z.ZodType<PinnedJd>;

const providerIds = Object.keys(PROVIDER_LABELS) as [ProviderId, ...ProviderId[]];
const unit = z.number().min(0).max(1);

export const themeSchema = z.enum(['system', 'light', 'dark']);

export const settingsSchema = z.object({
  provider: z.enum(providerIds).default('gemini'),
  model: z.string().default(''),
  fallbackModel: z.string().optional(),
  apiKey: z.string().default(''),
  customBaseUrl: z.string().default(DEFAULT_CUSTOM_BASE_URL),
  perProvider: z
    .partialRecord(z.enum(providerIds), z.object({ apiKey: z.string(), model: z.string(), fallbackModel: z.string().optional() }))
    .optional(),
  autoFillThreshold: unit.default(DEFAULT_THRESHOLDS.autoFill),
  suggestThreshold: unit.default(DEFAULT_THRESHOLDS.suggest),
  llmConfidenceThreshold: unit.default(DEFAULT_THRESHOLDS.llmConfidence),
  enabledSites: z.array(z.string()).default([]),
  disabledFields: z.record(z.string(), z.array(z.string())).default({}),
  assistMode: z.boolean().default(true),
  zdrOnly: z.boolean().default(false),
  theme: themeSchema.default('system'),
}) satisfies z.ZodType<Settings, unknown>;

export const DEFAULT_SETTINGS: Settings = settingsSchema.parse({});
