// Single source for app-wide names, thresholds, timeouts and site lists.

export const APP_NAME = 'ApplyMind';

export const DB_NAME = 'applymind';

export const DEFAULT_THRESHOLDS = {
  autoFill: 0.85,
  suggest: 0.7,
  llmConfidence: 0.8,
  /** similarity at which a newly captured question counts as already in the bank (section 8.5) */
  bankDuplicate: 0.92,
} as const;

export const LLM_TIMEOUT_MS = 30_000;
/** The classify request is small; it gets half the budget so drafts never hold up the form. */
export const CLASSIFY_TIMEOUT_MS = 15_000;
export const LLM_MAX_RETRIES = 1;

export const EMBEDDING_MODEL = 'Xenova/all-MiniLM-L6-v2';
export const EMBEDDING_DIM = 384;
/** Two questions are the same bank entry at this similarity (and a passing guard), section 8.5. */
export const SAME_QUESTION_SIMILARITY = 0.92;

/** Keyboard shortcut in the manifest that does the same as the Fill button. */
export const FILL_COMMAND = 'fill-form';
export const ASSIST_DEBOUNCE_MS = 400;
export const DUPLICATE_APPLICATION_WINDOW_DAYS = 60;

/** Job sites where the content script is injected automatically (section 15). */
export const TARGET_SITE_MATCHES = [
  'https://internshala.com/*',
  'https://*.internshala.com/*',
  'https://docs.google.com/forms/*',
  'https://www.naukri.com/*',
  'https://*.naukri.com/*',
  'https://www.foundit.in/*',
  'https://*.foundit.in/*',
  'https://boards.greenhouse.io/*',
  'https://job-boards.greenhouse.io/*',
  'https://job-boards.eu.greenhouse.io/*',
  'https://jobs.lever.co/*',
  'https://jobs.eu.lever.co/*',
  'https://jobs.ashbyhq.com/*',
  'https://*.myworkdayjobs.com/*',
] as const;

/** LLM provider + model download hosts. */
export const API_HOST_PERMISSIONS = [
  'https://generativelanguage.googleapis.com/*',
  'https://api.openai.com/*',
  'https://api.anthropic.com/*',
  'https://api.groq.com/*',
  'https://openrouter.ai/*',
  'https://huggingface.co/*',
  'https://cdn-lfs.huggingface.co/*',
  // Custom OpenAI-compatible servers on the user's own machine (any port). Other hosts are asked for at runtime.
  'http://localhost/*',
  'http://127.0.0.1/*',
] as const;

/** Any other custom server URL is requested at runtime (Settings → Save). */
export const OPTIONAL_HOST_PERMISSIONS = ['http://*/*', 'https://*/*'] as const;

export const DEFAULT_CUSTOM_BASE_URL = 'http://localhost:3001/v1';

export const PROVIDER_LABELS = {
  gemini: 'Google Gemini',
  openai: 'OpenAI',
  anthropic: 'Anthropic Claude',
  groq: 'Groq',
  openrouter: 'OpenRouter',
  custom: 'Custom (OpenAI-compatible)',
} as const;

export type ProviderId = keyof typeof PROVIDER_LABELS;

export const PROVIDER_MODEL_HINTS: Record<ProviderId, string> = {
  gemini: 'e.g. a fast "flash" model id from Google AI Studio',
  openai: 'e.g. a small "mini" model id',
  anthropic: 'e.g. a fast "haiku" model id',
  groq: 'e.g. an instant Llama model id',
  openrouter: 'e.g. vendor/model-name as listed on openrouter.ai',
  custom: 'Pick a fixed model, not auto, for consistent answers',
};

/** Where to get a key. */
export const PROVIDER_KEY_URLS: Partial<Record<ProviderId, string>> = {
  gemini: 'https://aistudio.google.com/apikey',
  openai: 'https://platform.openai.com/api-keys',
  anthropic: 'https://console.anthropic.com/settings/keys',
  groq: 'https://console.groq.com/keys',
  openrouter: 'https://openrouter.ai/keys',
};

/** Providers that work without an API key (a server on the user's own machine may not need one). */
export const KEY_OPTIONAL_PROVIDERS: ReadonlySet<ProviderId> = new Set(['custom']);

export const TRACKS = ['product', 'ai_engineering', 'data_science'] as const;

/** Placeholder the user must replace in their profile (section 17). */
export const TODO_MARKER = 'TODO';
