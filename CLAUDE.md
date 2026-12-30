# CLAUDE.md — ApplyMind: AI job application extension

> This file is the complete spec for this project. Claude Code: read all of it before writing code, follow it exactly,
> and keep the **Progress** section at the bottom up to date. If something here conflicts with your own idea, this file wins.
> If something is truly missing, pick the simplest option that respects the **Non-negotiable rules**, note it under
> **Decisions log**, and keep going. Do not ask the user about things this file already answers.

---

## 1. What we are building

A Chrome extension (Manifest V3) plus a full-page dashboard that:

1. **Autofills job application forms** on Indian and global job portals.
2. **Learns from every answer the user gives** (an "answer bank" with local embeddings), so the next form that asks the same thing in different words is filled automatically.
3. **Tailors an honest, ATS-friendly resume** for each job description (JD), adding only keywords the user can back up.
4. **Tracks every application** in a dashboard (status, notes, resume version used, fill metrics).

**Owner / first user:** Spandan Urade, a 2026 B.Tech CSE (Data Science) graduate in Nagpur, India, applying for APM / product roles and GenAI / AI engineering roles. The tool is built for one user first; open-sourcing comes later.

**Goal:** cut each application from roughly 30–45 minutes to under 10 minutes, measured by the fill metrics (section 12).

**Timeline:** 9 weeks at 2–3 hours a day. A usable MVP by the end of week 5 (the MVP gate), public v1.0 on GitHub by the end of week 9.

**Working name:** ApplyMind (rename freely; keep it in one constant `APP_NAME` in `lib/constants.ts`).

---

## 2. Non-negotiable rules

These apply to every line of code. Never break them, even if a later instruction seems to.

1. **Never auto-submit.** The extension fills and highlights; the user always clicks Submit. No bulk-apply, no auto-navigation through applications. No LinkedIn Easy Apply automation.
2. **The logic is built in; the user's API key only executes.** All decisions (matching, scoring, which keywords are allowed, what gets saved, validation) are deterministic TypeScript. The LLM only runs small, fixed, versioned prompts from `lib/prompts/` with strict Zod output schemas. Never send the LLM an open-ended request like "fill this form" or "tailor my resume".
3. **Identity fields never leave the browser.** Name, email, phone, address, pincode, date of birth, gender, LinkedIn/GitHub/portfolio URLs are filled locally by rules and are never included in any LLM prompt. Every prompt passes through `lib/redact.ts` first.
4. **Minimum context per LLM call.** Send only what one task needs (e.g. one bullet + its allowed keywords), never the whole profile.
5. **One batched LLM call per form fill.** All unknown fields, their dropdown options, and any open questions go in a single request. No per-field round trips.
6. **Honest tailoring.** Resume rewrites may only use facts and skills already in the profile. `lib/validator.ts` rejects any rewrite that introduces a new skill, tool, number or employer. Missing skills are shown separately as "skills to learn", never added.
7. **Company-specific open answers are never pasted raw** into another company's form. They are stored with company names removed (`draftOnly: true`) and used only as context for a new draft that the user reviews.
8. **Local-first.** All data lives in the browser (IndexedDB via Dexie + `chrome.storage.local`). No backend server. Only LLM API calls (and a one-time embedding model download) go over the network.
9. **Secrets.** The API key is stored only in `chrome.storage.local`, never in code, logs, the `requestLog` table, or git. `.env*`, `data/*.local.json` and `*.local.*` are in `.gitignore`.
10. **Bundle boundaries.** `pdfjs-dist` and `@react-pdf/renderer` are imported only from the dashboard and side panel. Never import them (or React) into `content.ts` or `background.ts`.

---

## 3. Tech stack (use exactly these)

| Layer | Package / tool | Notes |
|---|---|---|
| Extension framework | `wxt` (Manifest V3, Vite) | `npx wxt@latest init` with the React + TypeScript template |
| Language | TypeScript, `strict: true` | No `any` except at DOM boundaries, with a comment |
| UI | React 18+, Tailwind CSS, shadcn/ui | Side panel, popup, dashboard. Use `lucide-react` icons |
| Local DB | `dexie`, `dexie-react-hooks` | Schema in `lib/db.ts` |
| LLM calls | `ai` (Vercel AI SDK) + `@ai-sdk/google`, `@ai-sdk/openai`, `@ai-sdk/anthropic`, `@ai-sdk/groq` | Use `generateObject` with Zod schemas. OpenRouter via `@ai-sdk/openai` with `baseURL: 'https://openrouter.ai/api/v1'` |
| Schemas | `zod` | Every LLM output and every stored record type |
| Embeddings | `@huggingface/transformers` (Transformers.js) | Model `Xenova/all-MiniLM-L6-v2` (384-dim, normalized). Runs in an offscreen document |
| Similarity | Plain TypeScript cosine similarity | No vector DB |
| PDF text extraction (v2) | `pdfjs-dist` | Dashboard bundle only |
| PDF export | `@react-pdf/renderer` | Side panel / dashboard only |
| Charts | `recharts` | Dashboard insights |
| Diff view | `diff` (jsdiff) | Before/after bullet diff |
| Tests | `vitest` (unit), `@playwright/test` (e2e on saved HTML fixtures) | |
| Lint/format | ESLint + Prettier (WXT defaults are fine) | |

Do not add other runtime dependencies without writing the reason in the **Decisions log**.

---

## 4. Architecture

```
Job page (any frame)                         Extension
┌────────────────────────┐   messages   ┌──────────────────────────────┐
│ content.ts             │ ───────────▶ │ background.ts (service worker)│
│ - field scanner        │ ◀─────────── │ - LLM router (timeouts/retry) │
│ - edit tracker         │              │ - matcher + guard             │
│ - filler + formatter   │              │ - Dexie access                │
│ - JD reader            │              │ - redact before every call    │
│ - Assist mode observer │              └──────┬──────────────┬─────────┘
└────────────────────────┘                     │              │
                                        offscreen doc     LLM APIs (user's key)
Popup + side panel ◀──── messages ────▶  (Transformers.js   Gemini / OpenAI /
Dashboard page  ◀──── Dexie (shared) ──▶  embeddings)       Claude / Groq / OpenRouter
```

- **background.ts is the hub.** Content script, popup and side panel talk only to it via typed messages (`lib/messages.ts`). It owns DB writes and is the only place that calls the LLM.
- **Offscreen document** (`entrypoints/offscreen/`) loads the embedding model (heavy WASM; the service worker may be killed or lack APIs). Create it with `chrome.offscreen.createDocument({ url: 'offscreen.html', reasons: ['WORKERS'], justification: 'Run local embedding model' })` when first needed; reuse it while it exists.
- **Dashboard** is an unlisted WXT page (`dashboard.html`), opened with `browser.tabs.create({ url: browser.runtime.getURL('/dashboard.html') })`. It reads/writes Dexie directly.
- **Service worker lifecycle:** every LLM call uses an `AbortController` with a 30 s timeout, at most 1 retry, then falls back (rules or ask the user). Keep calls short; never rely on in-memory state surviving between events — persist what matters to Dexie or `chrome.storage.session`.

### Manifest (via `wxt.config.ts`)

- `permissions`: `storage`, `unlimitedStorage`, `sidePanel`, `offscreen`, `activeTab`, `scripting`, `tabs`
- `host_permissions`: the target job sites (section 15), plus `https://generativelanguage.googleapis.com/*`, `https://api.openai.com/*`, `https://api.anthropic.com/*`, `https://api.groq.com/*`, `https://openrouter.ai/*`, `https://huggingface.co/*`, `https://cdn-lfs.huggingface.co/*` (model download), `https://docs.google.com/forms/*`
- Content script: `matches` = target sites, `allFrames: true`, `runAt: 'document_idle'`. On any other site, inject on demand with `browser.scripting.executeScript` (`allFrames: true`) when the user clicks Fill (`activeTab`).
- CSP for extension pages must allow WASM: `"content_security_policy": { "extension_pages": "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'" }`.
- Side panel: `side_panel.default_path` = `sidepanel.html`.

---

## 5. Repository structure

```
applymind/
  CLAUDE.md                # this file
  wxt.config.ts
  entrypoints/
    background.ts          # LLM router (timeouts, retries), matcher calls, storage access, message handlers
    content.ts             # field scanner, edit tracker, filler, JD reader, Assist mode (all frames)
    offscreen/             # index.html + main.ts: local embedding model (Transformers.js)
    popup/                 # Fill button, quick status, open side panel / dashboard
    sidepanel/             # per-field review, staged status, Revert all, JD pin, tailoring, PDF export
    dashboard/             # tracker, answer bank editor, profile editor, resumes, insights, What was sent log, settings
  lib/
    constants.ts           # APP_NAME, thresholds, timeouts
    types.ts               # shared TS types (section 6)
    db.ts                  # Dexie schema + migrations
    messages.ts            # typed message contracts between parts
    llm.ts                 # provider setup (Gemini, OpenAI, Claude, Groq, OpenRouter), generateObject wrapper
    prompts/               # versioned prompt specs, one file per LLM task (section 9)
    schemas.ts             # Zod schemas for profile, LLM outputs, records
    redact.ts              # identity blocklist + placeholders before every LLM call
    embed.ts               # embedding requests to the offscreen document
    matcher.ts             # rule matching, cosine similarity, matching guard
    fieldTypes.ts          # field-type taxonomy + label patterns (section 7)
    formatter.ts           # fits values to inputs and dropdown options
    validator.ts           # honesty check with number and synonym normalization
    filler.ts              # value setting, event dispatch, Revert all
    scanner.ts             # DOM field discovery + label extraction
    jd.ts                  # JD extraction from pages
    sites/                 # one adapter per site (internshala.ts, naukri.ts, googleForms.ts, greenhouse.ts, ...)
    metrics.ts             # fill metrics
  components/              # shared shadcn/ui components
  data/
    profile.example.json   # committed template
    profile.local.json     # the real profile — gitignored
  tests/
    unit/                  # vitest
    fixtures/              # saved HTML of real application forms
    model-cases/           # cross-model, PII-leak and Indian-unit test cases (JSON)
    e2e/                   # playwright
  README.md
```

---

## 6. Data model (Dexie, `lib/db.ts`)

Six tables. Database name `applymind`, version 1. Every record type also has a Zod schema in `lib/schemas.ts`.

```ts
// lib/types.ts
export type Track = 'product' | 'ai_engineering' | 'data_science' | string;

export interface Profile {
  id: 'me';                          // single row
  identity: {                        // NEVER sent to any LLM
    fullName: string; firstName: string; lastName: string;
    email: string; phone: string; altPhone?: string;
    dob?: string;                    // YYYY-MM-DD
    gender?: string;
    address?: string; city: string; state: string; pincode?: string;
    linkedin?: string; github?: string; portfolio?: string;
  };
  education: Array<{
    level: 'class10' | 'class12' | 'ug' | 'pg' | 'diploma';
    institution: string; board?: string; degree?: string; branch?: string;
    startYear?: number; endYear: number;
    score: { kind: 'cgpa' | 'percentage' | 'marks'; value: number; outOf: number };
  }>;
  experience: Array<{
    id: string; company: string; title: string; mode?: 'remote' | 'onsite' | 'hybrid';
    start: string; end?: string;     // YYYY-MM
    bullets: Array<{ id: string; text: string; tracks: Track[] }>;
    tracks: Track[];
  }>;
  projects: Array<{
    id: string; name: string; link?: string; tech: string[];
    bullets: Array<{ id: string; text: string; tracks: Track[] }>;
    tracks: Track[];
  }>;
  skills: Array<{ name: string; aliases: string[]; group: string; tracks: Track[] }>;
  certifications?: Array<{ name: string; issuer?: string; year?: number }>;
  languages?: string[];
  screeningDefaults: {
    currentCtcLpa?: number;          // stored in LPA
    expectedCtcLpa?: number;
    expectedStipendMonthlyInr?: number;
    noticePeriodDays: number;        // 0 = immediate joiner
    immediateJoiner: boolean;
    preferredCities: string[];
    willingToRelocate: boolean;
    workModes: Array<'remote' | 'hybrid' | 'onsite'>;
    availableFrom?: string;          // YYYY-MM-DD
    internshipDurationMonths?: number;
    totalExperienceMonths: number;
  };
  summaryByTrack?: Record<Track, string>;
  updatedAt: number;
}

export type AnswerType = 'fixed' | 'semi_fixed' | 'open';

export interface Answer {
  id: string;
  question: string;                  // normalized label text as seen on the form
  fieldType: FieldType;              // from the taxonomy (section 7)
  embedding: number[];               // 384 floats, normalized
  embeddingModel: string;            // e.g. 'Xenova/all-MiniLM-L6-v2'
  answer: string;                    // redacted for open answers (company names → {COMPANY})
  type: AnswerType;
  locked: boolean;                   // AI never rewrites; always used as-is
  draftOnly: boolean;                // default true for 'open'; never pasted raw
  needsConfirm: boolean;             // value changes over time (notice period, location...)
  options?: string[];                // dropdown options seen with this question
  variants?: Array<{ question: string; embedding: number[] }>; // other wordings, from merged answers
  notSameAs?: string[];              // answers the user said are not duplicates of this one (v2.0)
  timesUsed: number; lastUsed: number;
  sourceSite: string; createdAt: number; updatedAt: number;
}

export type AppStatus = 'applied' | 'assessment' | 'interview' | 'offer' | 'rejected' | 'ghosted' | 'withdrawn';

export interface Application {
  id: string; company: string; role: string; site: string; url: string;
  jdText?: string; appliedOn: number; status: AppStatus;
  matchScore?: number;               // 0–100
  resumeVersionId?: string; track?: Track;
  fieldsTotal: number; fieldsAutoFilled: number; fieldsUserEdited: number; fillDurationSec: number;
  notes?: string; followUpOn?: number;
  manual?: boolean;                  // added by hand: left out of the fill-time numbers (v2.0)
  marks?: FillStatus[];              // the form strip, in page order (v2.0)
  statusHistory?: Array<{ status: AppStatus; at: number }>; // from v2.0 on; at 0 = time not known
}

export interface ResumeVersion {
  id: string; applicationId?: string; track: Track;
  jdKeywords: { matched: string[]; matchedAs: Record<string, string>; missing: string[] };
  tailored: Profile['experience'] | unknown; // structured tailored content
  pdfBlob?: Blob; pageCount: number; createdOn: number;
}

export interface RequestLogEntry {
  id: string; timestamp: number; provider: string; model: string;
  task: PromptTaskId; promptVersion: string;
  promptText: string;                // AFTER redaction — exactly what was sent
  form?: string; formName?: string;  // which form or job it was for; kept in the log only, never sent (v2.0)
  responseText: string; durationMs: number; ok: boolean; error?: string;
}
```

Dexie schema:

```ts
db.version(1).stores({
  profile: 'id',
  answers: 'id, fieldType, type, sourceSite, lastUsed',
  applications: 'id, company, role, site, status, appliedOn',
  resumeVersions: 'id, applicationId, track, createdOn',
  requestLog: 'id, timestamp, task',
  pinnedJd: 'id',                    // single row 'current': { text, url, company, role, pinnedAt }
});
```

**Settings** live in `chrome.storage.local` under `settings`:

```ts
interface Settings {
  provider: 'gemini' | 'openai' | 'anthropic' | 'groq' | 'openrouter';
  model: string;                     // user-entered model id
  apiKey: string;                    // never logged
  autoFillThreshold: number;         // default 0.85 (section 8)
  suggestThreshold: number;          // default 0.70
  llmConfidenceThreshold: number;    // default 0.80
  enabledSites: string[]; disabledFields: Record<string, string[]>; // site → field selectors
  assistMode: boolean;               // default true
  zdrOnly: boolean;                  // OpenRouter: send provider.data_collection='deny'
}
```

Provide JSON export/import of all tables (except the API key) from the dashboard.

---

## 7. Field-type taxonomy (`lib/fieldTypes.ts`)

Every form field is classified into exactly one type. Identity types are filled from `profile.identity` by rules and are **never** sent to the LLM — not even their labels need classifying by LLM if regex matches.

**Identity (local only):** `full_name`, `first_name`, `last_name`, `email`, `phone`, `alt_phone`, `dob`, `gender`, `address`, `city`, `state`, `pincode`, `country`, `citizenship`, `phone_country_code`, `current_location`, `linkedin`, `github`, `portfolio`, `resume_upload`, `cover_letter_upload`

**Education:** `degree`, `branch`, `college`, `graduation_year`, `ug_cgpa`, `ug_percentage`, `class10_score`, `class10_board`, `class10_year`, `class12_score`, `class12_board`, `class12_year`

**Screening (India-first):** `current_ctc`, `expected_ctc`, `expected_stipend`, `notice_period`, `immediate_joiner`, `preferred_cities`, `willing_to_relocate`, `relocate_to_city`, `work_mode`, `available_from`, `internship_duration`, `total_experience`, `current_company`, `current_title`

**Other structured:** `skills`, `languages`, `how_heard`, `consent_checkbox` (never auto-ticked; always highlighted), `yes_no_generic`

**Open (LLM draft, user reviews):** `why_company`, `why_role`, `about_yourself`, `project_description`, `other_open`

**Fallback:** `unknown` (highlight for the user)

Each type has: `labelPatterns: RegExp[]` (English + common Indian portal wording, e.g. `/expected\s*(ctc|salary|package)/i`, `/notice\s*period/i`, `/(10th|ssc|class\s*x\b)/i`, `/(12th|hsc|class\s*xii)/i`, `/\blpa\b/i`), `answerType: AnswerType`, `identity: boolean`, and a `fromProfile(profile, field) => string | undefined` resolver.

---

## 8. Autofill pipeline

### 8.1 Scan (`lib/scanner.ts`, in content script, every frame)

For each visible, enabled `input` (not hidden/submit/button), `select`, `textarea`, radio group, checkbox, and ARIA combobox/listbox (`role="combobox"`, `role="listbox"`), collect:

```ts
interface ScannedField {
  fieldId: string;            // stable id: frame path + CSS path; store in data-applymind-id
  kind: 'text' | 'email' | 'tel' | 'number' | 'date' | 'textarea' | 'select' | 'radio' | 'checkbox' | 'combobox' | 'file';
  label: string;              // <label for>, wrapping label, aria-label, aria-labelledby, placeholder, nearest preceding text, Google Forms question title
  helperText?: string;
  options?: string[];         // select/radio/combobox options (visible text)
  required: boolean;
  currentValue: string;
  maxLength?: number; inputMode?: string; pattern?: string;
}
```

Shadow DOM: walk open shadow roots. Site adapters (`lib/sites/*`) may override label extraction and option discovery for custom widgets.

### 8.2 Match (in background, `lib/matcher.ts`) — order matters

1. **Rules:** run `labelPatterns`. If an identity or education/screening type matches with a profile value, fill from profile. Done.
2. **Answer bank:** embed the label (offscreen, section 10), cosine-compare with `answers` of compatible `fieldType` (or all if unknown).
   - `≥ autoFillThreshold (0.85)` and passes the **guard** and `type !== 'open'` → fill.
   - `0.70–0.85` → fill as a highlighted suggestion (yellow).
   - Open answers (`draftOnly`) are never filled from the bank; they become context for an LLM draft.
3. **Matching guard (deterministic, must pass for any bank match):** reject the match if the two questions differ in any of:
   - opposing qualifiers: current/present vs expected/desired; start vs end; min vs max; from vs to; previous vs current; first vs last;
   - education level tokens: 10th/SSC/class X vs 12th/HSC/class XII vs graduation/UG vs PG;
   - different numbers or years in the label;
   - different city/place names (keep a list of ~100 Indian cities + "abroad", "remote");
   - different company names.
   Rejected matches go to step 4 (or are highlighted).
4. **LLM (one batched call per form):** everything still unresolved goes to the `classify_fields` task (section 9) — labels, helper text, options only. Open questions go to `draft_open_answers` in the **same request** (combine into one `generateObject` call with a union schema `{ fields: [...], drafts: [...] }`). LLM result with `confidence ≥ 0.80` → fill; below → highlight.
5. Anything left → highlight red as "needs you".

### 8.3 Format (`lib/formatter.ts`)

Before filling, fit each value to its control:
- number inputs: strip text ("Immediate" → `0` for notice-period days; "4.5 LPA" → `4.5` or `450000` depending on helper text/label: if label/helper says "in lakhs"/"LPA" use lakhs; if "per annum"/"₹"/"INR" with large maxLength use rupees; monthly stipend → monthly ₹).
- CGPA vs percentage: convert only when the form asks for the other unit and the formula is stated or standard (`percentage ≈ CGPA × 9.5` for many Indian universities) — mark these as highlighted suggestions, never silent.
- dates: format to the input type (`YYYY-MM-DD` for `type=date`, else match placeholder like `DD/MM/YYYY`).
- select/radio/combobox: exact match → case-insensitive → normalized (strip punctuation, "3-6 months" ranges contain value) → if still ambiguous, use the option the LLM picked in the batched call → else highlight.
- Yes/No: map booleans; never tick consent checkboxes.

### 8.4 Fill (`lib/filler.ts`)

- Save every field's pre-fill value first (for **Revert all**).
- React/Angular-safe set: use the native setter, then dispatch events:
  ```ts
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype
              : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  el.dispatchEvent(new Event('blur', { bubbles: true }));
  ```
- Radio/checkbox: `click()` only if the state differs.
- Custom comboboxes: open → type → pick option via adapter.
- File inputs: never fill automatically; highlight and tell the user which resume version to upload.
- Visual state (v2.0): a thin outline and a small mark at the field's top right corner: solid green = filled, yellow with a stroke (dashed outline) = check it, hollow red = needs you. Hover or focus shows the source ("From your profile", "answer bank 0.91", "AI 0.84"). Colours follow the light or dark page behind the field.
- Respect `disabledFields` and per-site disable toggle.

### 8.5 Edit tracking and learning

- From the moment Fill runs (or the user starts typing), track every field's latest value in memory on `input`/`change` events. Do **not** rely on reading values at submit time — SPAs unmount forms and redirect.
- Flush the snapshot to background on: form `submit`, click on a submit-like button, `pagehide`/`beforeunload`, or the side panel's **Save answers** button.
- On flush: for each non-identity field whose question is not already in the bank (by guard-passing similarity ≥ 0.92), create an `Answer`. If the user edited an auto-filled value, update that answer (unless `locked`). Open answers: remove the company name (replace with `{COMPANY}`) and set `draftOnly: true`.
- Log/update the `Application` (company, role, URL, JD, metrics).

### 8.6 Assist mode (multi-step forms)

A `MutationObserver` on `document.body` (debounced 400 ms) detects newly mounted fields (Naukri recruiter questionnaires that reveal one question at a time, multi-section Google Forms). Show a small floating "Fill" chip next to new fields, never on top of the field and reachable with Tab right after it; clicking it runs the pipeline for just those fields (still batched per click). Respect `settings.assistMode`.

### 8.7 Side panel UX (v2.0)

- Three tabs: **Fill** (opens first), **Job** and **Resume**. Seldom-used actions are in one menu: Fill again, Revert all, Save answers, Mark as applied, Turn off on this site, Dashboard.
- **One main button** that follows the state: "Fill this form" → "Review N fields" → "Ready to submit on the page" (text, not a button: the user submits). It is off while a fill runs (no double calls).
- **Form strip** in page order, one mark per field; a click goes to that field. While filling, the marks fill in one by one with the current step in words ("Classifying 4 fields…").
- **Lists:** Needs you, Check these, then Filled and Left as is folded. Short choices can be answered in the list.
- **Review one by one:** one field at a time, the page scrolls to it, and dropdowns, radios and checkboxes offer the form's own options. Uploads and consent boxes are always done on the page.
- **Review shortcuts:** Enter accepts, E edits, arrows move. They do nothing while an input, textarea, select, contenteditable or button has the focus. In a written answer, Cmd/Ctrl+Enter accepts and Enter adds a new line.
- **AI drafts** show a character count, the facts they used, and Try again, Shorter and Longer. All three go through `draftQuestion`, so redaction and the honesty check run on every draft, and a refused one leaves the text as it was.
- **Job tab:** Pin JD, Paste JD, track; required skills first, what the profile has against what is missing, and how the score was worked out.
- **Resume tab:** before and after per bullet, and a live preview of the PDF pages. `pdfjs-dist` and the PDF writer load only when this tab is opened.
- **Clear states:** no profile, no form on this page, AI not set up, AI busy, site turned off, already applied (same company + role, case-insensitive, within 60 days).
- Pin JD and Fill always read the job description from the page again.
- No `title` tooltips: visible text or the shared Tooltip.

---

## 9. LLM layer

### 9.1 Providers (`lib/llm.ts`)

```ts
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import { createAnthropic } from '@ai-sdk/anthropic';
import { createGroq } from '@ai-sdk/groq';

function getModel(s: Settings) {
  switch (s.provider) {
    case 'gemini': return createGoogleGenerativeAI({ apiKey: s.apiKey })(s.model);
    case 'openai': return createOpenAI({ apiKey: s.apiKey })(s.model);
    case 'anthropic': return createAnthropic({ apiKey: s.apiKey,
      headers: { 'anthropic-dangerous-direct-browser-access': 'true' } })(s.model);
    case 'groq': return createGroq({ apiKey: s.apiKey })(s.model);
    case 'openrouter': return createOpenAI({ apiKey: s.apiKey, baseURL: 'https://openrouter.ai/api/v1' })(s.model);
  }
}
```

- Model id is user-entered in Settings (no hard-coded model names; show a hint to use a fast/cheap model). Add a **Test connection** button that runs a tiny prompt.
- Wrapper `runTask(taskId, input)`: redact → build prompt from `lib/prompts/<task>.ts` → `generateObject({ model, schema, system, prompt, temperature: 0, abortSignal })` with 30 s timeout → on schema failure retry once with the validation error appended → else return a typed failure so callers fall back.
- Every call writes a `requestLog` entry with the **redacted** prompt text and response (never the API key).
- If provider is OpenRouter and `zdrOnly`, send `provider: { data_collection: 'deny' }` in the request body (via `providerOptions`/extra body).

### 9.2 Prompt library (`lib/prompts/`)

Each file exports `{ id, version, system, buildPrompt(input), schema }`. Prompts must contain: role, numbered rules, 2–3 short examples, the exact output format, and "If unsure, return low confidence; never invent facts." Temperature 0.

| Task id | Input (after redaction) | Output schema (Zod) |
|---|---|---|
| `classify_fields` | `[{fieldId, label, helperText, kind, options?}]`, list of allowed field types (non-identity only) | `{ fields: [{ fieldId, fieldType, option?: string (must be one of options), confidence: 0–1 }] }` |
| `draft_open_answers` | per question: `{fieldId, label, maxLength?}`, JD summary, relevant profile facts (non-identity), up to 3 matched past answers (redacted), `{COMPANY}` / `{ROLE}` | `{ drafts: [{ fieldId, text, usedFacts: string[], confidence }] }` — text ≤ maxLength, uses only given facts |
| `answer_from_facts` | short and multiple-choice questions, at most 20 non-identity facts | `{ answers: [{ fieldId, answer: option or short text or null, fact, confidence }] }` — always reviewed |
| `extract_jd` | JD text (strip emails/phones/URLs) | `{ company?, role?, mustHave: string[], niceToHave: string[], keywords: string[], seniority?, location? }` |
| `rewrite_bullet` | one bullet text, allowed keywords (matched only), facts for that bullet, `maxChars` = original length × 1.1 | `{ text, usedKeywords: string[] }` |
| `parse_resume` (v2) | redacted resume text | partial `Profile` without `identity` |

Cross-model consistency: the same prompts must pass the `tests/model-cases/` suite on at least 2 providers before release.

### 9.3 Redaction (`lib/redact.ts`)

- Remove every identity field value from any text (exact and case-insensitive match of name parts, email, phone digits with/without +91/spaces/dashes, URLs, pincode, DOB in common formats).
- Regex sweep for emails, Indian phone numbers (`(\+91[\s-]?)?[6-9]\d{9}` plus spaced variants), URLs, 6-digit pincodes.
- Replace the user's name with `{NAME}`, company names in stored open answers with `{COMPANY}`; swap back locally after the response.
- Exported `assertNoPII(text)` used in tests and (in dev builds) before every call — throws if anything slips through.
- v2 PDF parsing: extracted resume text goes through redaction before `parse_resume`; identity header fields are parsed locally with regex.

---

## 10. Embeddings (`entrypoints/offscreen/`, `lib/embed.ts`)

```ts
import { pipeline } from '@huggingface/transformers';
const extractor = await pipeline('feature-extraction', 'Xenova/all-MiniLM-L6-v2');
const out = await extractor(texts, { pooling: 'mean', normalize: true }); // 384-d
```

- Normalize label text before embedding: lowercase, strip `*`, "(required)", punctuation, extra spaces.
- `embed.ts` in background: ensure offscreen doc exists → `runtime.sendMessage({ type: 'embed', texts })` → `number[][]`. Batch all labels of a form in one message.
- Store `embeddingModel` with each answer. On model change, a dashboard button "Re-embed answer bank" recomputes all.
- Cosine = dot product (vectors are normalized).
- First load downloads the model (~25 MB) from Hugging Face and caches it; show "Loading local embeddings (first time only)".

---

## 11. Resume tailoring (v2)

1. **JD source:** read JD from the page (`lib/jd.ts`: site adapter selector, else largest text block containing "responsibilities|requirements|qualifications"), or the **pinned JD** (pin on the job-board tab, carry to the form tab, e.g. a Google Form), or pasted text.
2. **Pick a track** in the side panel (Product / AI Engineering / Data Science). Only profile items tagged with that track (or untagged) are considered.
3. **Extract** JD keywords via `extract_jd`.
4. **Match deterministically** against profile skills + aliases + synonym map (`lib/validator.ts` → `SYNONYMS`, e.g. `JS↔JavaScript`, `ML↔Machine Learning`, `GenAI↔Generative AI`, `LLM↔Large Language Model`, `PM↔Product Management`). Each keyword is `matched`, `matchedAs` (synonym), or `missing`.
5. **Match score** = weighted: mustHave matched ×2 + niceToHave matched ×1, divided by max possible, ×100.
6. **Rewrite** only bullets relevant to matched keywords, one `rewrite_bullet` call each (these may be batched into one call with an array schema), each within `maxChars`.
7. **Validate** every rewrite (`lib/validator.ts`):
   - extract skills/tools (against a known-terms list + profile skills) → any term not in profile (after synonym normalization) → reject;
   - extract numbers (normalize `1,000`=`1000`=`1k`, `10 lakh`=`1000000`, `%`) → any number not in the original bullet/profile → reject;
   - company names not in profile → reject;
   - over `maxChars` → reject.
   Rejected → keep the original bullet and show why.
8. **Review:** before/after diff per bullet (jsdiff), match score, missing-skills list ("skills to learn"). User accepts or edits each bullet.
9. **Export** one-column ATS PDF (`@react-pdf/renderer`): standard section headings (Summary, Skills, Experience, Projects, Education, Certifications), standard fonts (Helvetica), no tables/columns/images/icons, text-selectable. Show the page count before export; warn if > 1 page.
10. Save a `ResumeVersion` linked to the application.

---

## 12. Fill metrics (`lib/metrics.ts`)

Per application: `fieldsTotal`, `fieldsAutoFilled` (filled and not changed by the user), `fieldsUserEdited`, `fillDurationSec` (from first Fill click to flush). The v1 goal stays the yardstick: a median `fillDurationSec` under 600 over 10 real applications, with the auto-fill rate reported. On screen it is called "Your fill time", never "MVP gate". It is on Insights. Applications added by hand (Phase 4) are left out of the averages.

---

## 13. Dashboard (`entrypoints/dashboard/`, v2.0)

Left nav with pages. The phase that builds each part is in brackets; until then the v1.1 page stays.

1. **Home** (Phase 4, the page the dashboard opens on) — follow-ups due today, what the profile is missing, recent applications, first-run checklist.
2. **Tracker** (Phase 4) — table with five columns (role and company, status, applied, form strip, follow-up) and a kanban toggle; filters by status/site/track; details, notes, JD, resume used and status history in a drawer; add an application by hand; quick follow-up choices.
3. **Profile** (Phase 5) — section list with what is missing, tag and date inputs, reorder, a Save bar and a question before unsaved edits are lost; import from JSON or PDF, reviewed item by item.
4. **Answer bank** (Phase 5) — list and detail; edit, delete, **merge**, **lock**, `needsConfirm`, `draftOnly`, "Re-embed all"; filters and duplicate suggestions.
5. **Resumes** (Phase 6) — versions with JD, track, score, page count and thumbnails; re-download; compare two with the changed words marked.
6. **Insights** (Phase 6) — what changed first, then applications per week, response rate by site and track, fill time and auto-fill rate, most frequent missing skills (recharts).
7. **What was sent** (Phase 6) — `requestLog` grouped by form: time, provider, model, task, expandable redacted prompt + response.
8. **Settings** (Phase 6) — AI (provider, key, test), Matching (thresholds, Assist mode), Appearance, Sites, Data (Export/Import JSON, Clear all data). Show privacy notes: Gemini free tier may use prompts to improve Google products and may be human-reviewed — a paid tier is recommended for real use; with OpenRouter enable ZDR. Recommend setting a spending limit on the API key.

Quick search (Ctrl/Cmd+K) over pages, applications and answers comes in Phase 6.

---

## 14. Privacy summary (also put this in README)

| Data | Sent to the LLM? | Handling |
|---|---|---|
| Name, email, phone, address, DOB, gender, links | Never | Filled locally by rules |
| Profile facts (skills, projects, experience) | Only what one task needs | One bullet + allowed keywords, never the whole profile |
| Past answers | Only matches for an open question | `redact.ts` removes phones/emails/URLs; name → `{NAME}`, company → `{COMPANY}` |
| JD and field labels | Yes | Public text from the job page |
| API key | Only to its own provider as the auth header | `chrome.storage.local`; not encrypted against malware on the computer |

Honest claim: "minimal and transparent", not "anonymous" — resume details can still identify the user.

---

## 15. Target sites

Build adapters in this order. **Fill in the first two before week 2** (ask the user once at the start of week 2 if still blank; default: Internshala + Google Forms):

- SITE_1: `internshala.com` (confirmed 2026-12-13)
- SITE_2: `docs.google.com/forms` (confirmed 2026-12-13)
- Then: `naukri.com` (needs Assist mode), `foundit.in`, `boards.greenhouse.io` / `job-boards.greenhouse.io`, `jobs.lever.co`, Workday (`*.myworkdayjobs.com`, shadow DOM + multi-step — last).

For each site, save 2–3 real application pages as HTML into `tests/fixtures/<site>/` (user does this via Save Page As) and write e2e tests that load them.

---

## 16. Testing

- **Unit (vitest):** matcher guard cases (Current vs Expected CTC, 10th vs 12th, Pune vs Bengaluru relocation, start vs end date — all must be rejected; true paraphrases must pass), formatter (LPA/₹/monthly, CGPA/percentage, dates, dropdown ranges), redact (`assertNoPII` on adversarial strings: phone with spaces, +91, emails inside sentences, portfolio URLs inside old answers), validator (1k vs 1,000, JS vs JavaScript allowed; new tool/number rejected).
- **Model cases (`tests/model-cases/*.json`):** 30–60 cases with expected outputs for `classify_fields`, `extract_jd`, `rewrite_bullet`, including Indian unit cases (LPA vs monthly ₹, CGPA vs percentage) and PII-leak stress tests. Script `pnpm test:models --provider gemini` runs them against a real key (from env var `TEST_API_KEY`, never committed) and prints pass rate. Release requires ≥ 90% on 2 providers.
- **E2E (playwright):** load extension + fixture page, run Fill, assert filled values and highlights; assert nothing was submitted.
- Run `pnpm typecheck && pnpm test` before every commit.

---

## 17. Seed profile (save as `data/profile.local.json`, gitignored)

Create `data/profile.example.json` (fake data, committed) and `data/profile.local.json` from the values below. Fields marked `TODO` must be filled by the user — leave them as `"TODO"` and show a warning in the dashboard Profile page until filled.

- Name: Spandan Urade · Location: Nagpur, Maharashtra · DOB: in `data/profile.local.json` only
- Email / phone / address / pincode / gender: TODO
- LinkedIn: `https://linkedin.com/in/spandan-urade` · GitHub: `https://github.com/SpandanUrade2004`
- UG: B.Tech, Computer Science & Engineering (Data Science), Tulsiramji Gaikwad Patil College of Engineering and Technology, Nagpur, 2022–2026, CGPA in `data/profile.local.json` only
- Class XII: Sanskar Junior College, Maharashtra State Board, 2022, marks in `data/profile.local.json` only
- Class X: Sanskar Vidya Sagar, CBSE, 2020, marks in `data/profile.local.json` only
- Experience:
  - Data Science Intern, WeIntern, remote, 2026-01 to 2026-07 — bullets TODO (tracks: data_science, ai_engineering)
  - AI Developer Intern, Blue Planet Infosolutions, remote, 2026-01 (about 1 month) — bullets TODO (tracks: ai_engineering)
- Projects: EventFlow (bullets/tech TODO), Smart Attendance System (facial recognition; bullets/tech TODO), ApplyMind (this project; add once the MVP works)
- Skills: TODO (with aliases and track tags)
- Screening defaults: fresher (`totalExperienceMonths` from internships only if a form asks for internship experience, else 0 full-time), `immediateJoiner: true`, `noticePeriodDays: 0`, current CTC: not applicable (fresher), expected CTC / stipend: TODO, preferred cities: TODO, relocation: TODO, work modes: TODO
- Tracks in use: `product`, `ai_engineering`, `data_science`

---

## 18. Build plan (9 weeks) with acceptance criteria

Work one week at a time. At the end of each week: all tests green, commit, update **Progress**.

**Week 1 — Foundation**
- WXT + React + TS + Tailwind + shadcn scaffold; entrypoints for background, content, popup, sidepanel, dashboard, offscreen.
- `lib/db.ts` with all six tables; `lib/schemas.ts`; `lib/types.ts`; Settings page with provider/model/API key + Test connection.
- Profile JSON import into Dexie; Profile page (read/edit).
- `lib/fieldTypes.ts` full taxonomy; prompt specs for `classify_fields` and `draft_open_answers` (files exist with schemas, examples).
- ✅ Done when: extension loads unpacked in Chrome, dashboard opens, profile imported and editable, Test connection succeeds with a Gemini key.

**Week 2 — Basic autofill**
- `scanner.ts`, `filler.ts` (native setter + events), `formatter.ts`, rule matching from profile, **Revert all**, adapters for SITE_1 and SITE_2, fixtures + e2e.
- ✅ Done when: on both sites, identity, education and screening fields fill correctly from rules, Revert all restores everything, nothing is submitted.

**Week 3 — LLM mapping and capture**
- `llm.ts`, `runTask`, `redact.ts` + `assertNoPII`, `requestLog` writes; single batched `classify_fields` + `draft_open_answers` call; edit tracker + snapshot flush; answer creation; side panel review with staged status.
- ✅ Done when: unknown fields are classified in one call, low-confidence ones are highlighted, a new question answered once is stored, and no identity value appears in any logged prompt.

**Week 4 — Answer bank brain**
- Offscreen doc + Transformers.js embeddings; cosine search; **matching guard**; draft-only open answers with company removal; thresholds; Assist mode (if Naukri is a first site; else v2).
- ✅ Done when: guard unit tests pass, a paraphrased question on a second site is auto-filled from the bank, a "Why join X?" answer is never pasted into another company's form.

**Week 5 — Metrics and MVP gate**
- `metrics.ts`; Application logging; cross-model + adversarial test run on 2 providers; fix what fails; use the extension on 10 real applications.
- ✅ MVP gate: 10 applications done with the tool, median fill time < 10 min, model-case pass rate ≥ 90% on 2 providers.

**Week 6 — Dashboard**
- Tracker (table + kanban), Answer bank editor (edit, merge, lock, needsConfirm, draftOnly, re-embed), JSON export/import, What was sent page, duplicate warning.

**Week 7 — JD and matching**
- `jd.ts` + site JD selectors, JD pinning, track selection, `extract_jd`, deterministic keyword matching with synonyms, match score, missing skills; PDF resume parsing into profile (`pdfjs-dist`, redacted `parse_resume`).

**Week 8 — Tailoring and export**
- `rewrite_bullet` with length budget, `validator.ts`, diff review UI, ATS PDF export with page count, ResumeVersion saving.

**Week 9 — Ship**
- 2 more site adapters, Playwright tests on saved forms, README (features, privacy table, setup, demo GIF), v1.0 GitHub release, LinkedIn post draft. Insights charts only if time allows (optional for v1.0).

**Later (optional, not in v1):** cover letter drafts, Gmail read-only status sync, Supabase cloud sync, local model mode (Ollama) so nothing leaves the machine, fine-tuning a small model on reviewed test cases (enable only if it beats prompt-only on the model-case suite).

---

## 19. Risks to keep in mind while coding

| Risk | Handling |
|---|---|
| Complex forms (Workday shadow DOM, iframes, custom dropdowns) | Site adapters, all frames, fixtures; Workday last |
| React forms ignore `.value =` | Native setter + events (8.4) |
| Wrong matches on short labels | Matching guard (8.2) |
| Company answers leaking | `draftOnly` + `{COMPANY}` redaction |
| Lost answers on submit | Edit tracking + flush on many triggers (8.5) |
| Service worker killed mid-call | 30 s timeout, 1 retry, offscreen for heavy work |
| Embedding mismatch across models | One local model, `embeddingModel` stored, re-embed |
| Fabricated resume content | Validator (11.7), user approves every bullet |
| Validator false positives | Number + synonym normalization |
| API key leak | `chrome.storage.local` only, never logged, `.gitignore` |
| Free-tier rate limits | One batched call per form; cache; clear error message |
| Site rules / bans | Never auto-submit or bulk-apply |
| Scope creep | Finish each week's ✅ before starting the next; Later stays later |

---

## 20. Coding conventions

- Small pure functions in `lib/`, unit-tested; UI components thin.
- All cross-context messages typed in `lib/messages.ts` (discriminated union on `type`).
- No `console.log` of profile data, prompts or keys in production builds; use a `debug()` helper gated by a dev flag.
- Errors shown to the user in plain words ("Your API key was rejected by Gemini — check it in Settings").
- Commit messages: `feat:`, `fix:`, `test:`, `docs:`, `chore:`.
- Use `pnpm`.

---

## 21. Decisions log

Record any decision not covered above (date — decision — reason).

- 2026-12-13 — Spec created from the planning doc.
- 2026-12-13 — Versions from the WXT template / latest: WXT 0.21, React 19, Tailwind v4 (`@tailwindcss/vite`), AI SDK v7 (`generateObject` still exported), Zod 4, Dexie 4.
- 2026-12-13 — shadcn/ui components are hand-written in `components/ui/` (no shadcn CLI). Added shadcn's own helper deps: `class-variance-authority`, `clsx`, `tailwind-merge`.
- 2026-12-13 — Dev dependency `fake-indexeddb` added so Dexie can be unit-tested in Node.
- 2026-12-13 — Extra lib files: `settings.ts` (chrome.storage.local), `profile.ts` (import + TODO detection), `utils.ts` (`cn`, `newId`), `debug.ts`. `ScannedField` and `FieldKind` live in `types.ts`.
- 2026-12-13 — `screeningDefaults.willingToRelocate` is optional so it can stay unset (TODO) until the user decides. Rules never fill an unset value or a "TODO" string.
- 2026-12-13 — `'test_connection'` added to `PromptTaskId` so Test connection calls show in "What was sent".
- 2026-12-13 — Profile import is a file picker on the Profile page (an extension cannot read `data/profile.local.json` from disk).
- 2026-12-13 — Profile page edits identity, education, screening and skills as forms; experience, projects, certifications, languages and summaries are edited as JSON until the week 6 dashboard work.
- 2026-12-13 — Settings Export/Import JSON and Clear all data move to week 6 together with the JSON export task. OpenRouter ZDR request option is wired in week 3 with `runTask`.
- 2026-12-13 — Side panel opens from the popup button (needs a user gesture), not via a background message.
- 2026-12-13 — Fill/Revert: background calls `window.__applymind.fill()/revert()` in every frame with `scripting.executeScript` (same isolated world as the content script). This returns one result per frame; a broadcast `tabs.sendMessage` only returns the first frame's answer. Last fill result per tab is kept in `chrome.storage.session` (`fill:<tabId>`) for the side panel.
- 2026-12-13 — "Disable on this site" is stored as `'*'` in `settings.disabledFields[siteKey]` (no new settings field).
- 2026-12-13 — Fill never overwrites a field that already has a value (status "Left as is").
- 2026-12-13 — Rich-text editors (`contenteditable`, e.g. Internshala's Quill cover letter) are scanned as kind `textarea`. A lone checkbox's label is its question heading plus its own text, so consent wording is detected.
- 2026-12-13 — Free-text fields with no unit hint get "6 LPA" for CTC and "Immediate" for a 0-day notice period; number inputs get bare numbers.
- 2026-12-13 — Fixtures: `synthetic-*.html` (hand-written copies of each site's widget structure) are committed; real saved pages go in as `*.local.html`, gitignored because they can contain personal details. E2E serves them at the real site URL via `page.route` with all other requests blocked.
- 2026-12-13 — Dev dependencies `jsdom` (DOM unit tests) and `@playwright/test` (e2e) added; `pnpm test:e2e` builds then runs Playwright.
- 2026-12-13 — Saved pages are server HTML without the site's JavaScript. `tests/fixtures/prepare.ts` re-creates what that script does on load (Google Forms: removes `disabled`/`aria-disabled` from inputs). E2E on real pages asserts only what must hold everywhere (fill succeeds, nothing submitted, Revert all restores the exact state); value checks live in the synthetic pages and `tests/unit/realPages.test.ts`.
- 2026-12-13 — Immediate joiners with no `availableFrom`: choice questions get "Immediately"; date fields get today's date as a yellow suggestion.
- 2026-12-13 — The batched call is its own versioned prompt `fill_form` (task id added) that reuses the `classify_fields` and `draft_open_answers` rules, schemas and validators. One call per frame that has unresolved fields (forms live in one frame on all current sites).
- 2026-12-13 — Questions with a known type but no profile value (e.g. "How did you hear about us") are not sent to the AI: only the user knows the answer. They stay red, and the answer is learned once the user fills it.
- 2026-12-13 — `assertNoPII` runs before every call in all builds, not only dev builds: a stopped request is safer than a leak.
- 2026-12-13 — Until embeddings (week 4), an existing answer is matched by field type + normalized question text. Short answers that contain personal details are not stored.
- 2026-12-13 — Answer bank page shows a read-only list with delete in week 3 so saved answers can be checked; the full editor stays in week 6.
- 2026-12-13 — Fill runs in two steps: rule values are filled at once, then the single AI call runs and only the fields it changed are updated (`matchFields` → `aiFields`). The page is useful while the AI works.
- 2026-12-13 — Background keeps itself alive during AI calls (an extension API call every 20 s); Chrome otherwise stops the worker after ~30 s of waiting on a fetch. An empty reply from background becomes a plain "try again" error.
- 2026-12-13 — Gemini calls ask for low thinking (2.5 Flash: budget 0; 2.5 Pro: 128; Gemini 3+/4: level "low"); if the model rejects that setting the call is retried once without it. A timeout is not retried (it would double the wait); unknown questions stay with the user.
- 2026-12-13 — Gemini 3 and newer (direct or via OpenRouter `google/…`) run at the provider's default temperature instead of 0: Google warns that lower values can make these thinking models loop, and the user's calls hung for 30 s while the same request without `temperature: 0` answered in 1.5 s. Outputs are still fixed by strict schemas and deterministic validation. All other models keep temperature 0.
- 2026-12-13 — License: Apache-2.0 (`LICENSE`, `NOTICE`). Code lives in the private GitHub repo `SpandanUrade2004/ApplyMind`, to be made public at v1.0. Default branch `main`.
- 2026-12-13 — Commit credit: commits where Claude wrote the code end with the Claude co-author line; license, setup and progress/decision commits are the owner's only.
- 2026-12-13 — The ONNX runtime (`ort-wasm-simd-threaded.jsep.*`, ~28 MB) is copied into the extension at build time (`/ort/`) and loaded with `env.useWasmCache = false`, one thread: extension CSP blocks the CDN copy and blob-URL modules. Model weights still download once from Hugging Face and are cached by the browser. The built extension is ~55 MB.
- 2026-12-13 — Measured in Chrome: true paraphrases score 0.65–0.78 with MiniLM, so most bank matches are yellow suggestions at the spec thresholds (0.85 / 0.70); "Current CTC" vs "Expected CTC" scores 0.77, which the guard rejects. Thresholds stay as specified and are editable in Settings.
- 2026-12-13 — A bank answer is compared only with fields of the same or an unknown type; the guard then checks every candidate. An unsure guard rejects (safe direction). Answers saved without an embedding are embedded on the next Fill.
- 2026-12-13 — Fill order is rules (instant) → `matchRest` (answer bank, then one AI call) so the bank's model load never delays rule fills.
- 2026-12-14 — Transient errors (429/5xx/network) get up to 2 backoff retries plus an optional fallback model, within the 30 s budget; this extends section 9.1's single retry, which stays for shape errors.
- 2026-12-14 — Retry details: backoff 1 s then 3 s (+ up to 0.25 s jitter), or `Retry-After` capped at 5 s; a retry or fallback is skipped if fewer than 2 s of the 30 s budget would be left. The fallback model (`settings.fallbackModel`, same provider and key) gets one try and only after 429/5xx — not after network errors, which would fail there too. 400/401/403/404 and our own timeout are never retried. Every attempt is logged with `attempt` and `httpStatus`. When all fail, the side panel and popup say e.g. "Google Gemini is busy right now — filled 9 of 12 fields, 3 need you."
- 2026-12-14 — Rule 5 is now 'one batched request per task per form' (classify + drafts in parallel), not one combined request, because combined calls exceeded the 30 s timeout on Gemini 3.5 Flash. Still no per-field calls.
- 2026-12-14 — Split details: `classify_fields` (15 s budget) and `draft_open_answers` (30 s, v1.1.0, now also returns company/role) start together; classified fields fill as soon as their answer arrives, open questions show "Drafting an answer…" until drafts arrive (background `collectDrafts` job). If drafts fail or time out, classified fields stay filled and open questions stay "needs you". No drafts request when the form has no open questions. The combined `fill_form` prompt is removed; its task id stays so old log entries still load.
- 2026-12-14 — Gemini 3+ Flash and Flash-Lite use `thinkingLevel: 'minimal'`, Pro keeps 'low'. If a model rejects the level (400), it steps down 'minimal' → 'low' → no setting.
- 2026-12-14 — Measured with `pnpm probe:speed` (live key from `TEST_API_KEY`, never stored): on gemini-3.5-flash-lite the classify request answers in 1.6 s (plain "ok": 1.4 s; without the type enum: 1.5 s), so the schema and thinking setting are not the bottleneck. The 15–30 s timeouts on gemini-3.5-flash were Google overload ("high demand" 503s, or requests left waiting). gemini-2.5-flash is closed to new keys. Recommended setup: gemini-3.5-flash-lite as the model or as the fallback model.
- 2026-12-14 — AI output schemas list every key as required; keys that may be absent are nullable instead of optional (`option`, `company`, `role`), because strict structured-output providers (OpenAI strict mode, Meta via OpenRouter) reject optional keys with a 400. A unit test checks every prompt schema for this. classify_fields → v1.1.0, draft_open_answers → v1.2.0.
- 2026-12-15 — Settings remember the API key, model and fallback model per provider (`settings.perProvider`, chrome.storage.local only); changing the provider in Settings restores that provider's saved values, and the dropdown marks providers with a saved key. `apiKey`/`model` stay the active provider's values, so nothing else changes. `withoutApiKey` blanks every saved key.
- 2026-12-15 — Custom OpenAI-compatible provider added (FreeLLMAPI, Ollama, LM Studio). A server on the user's own machine still fits rule 8: no ApplyMind backend.
- 2026-12-15 — Custom provider details: `createOpenAI({ apiKey, baseURL }).chat(model)` from the existing `@ai-sdk/openai`, not `@ai-sdk/openai-compatible` — no new dependency, and its Chat Completions call sends a JSON-schema `response_format`, which FreeLLMAPI, Ollama and LM Studio support; the openai-compatible package would only send plain JSON mode by default. Settings: base URL (default `http://localhost:3001/v1`), key optional (a dummy bearer token is sent when empty), model id with the hint "Pick a fixed model, not auto, for consistent answers." `http://localhost/*` and `http://127.0.0.1/*` (any port) are host permissions; any other base URL host is asked for once on Save via `optional_host_permissions`. A server that refuses connections is not retried and shows "Can't reach your custom AI server at <URL> — is FreeLLMAPI running?"; the fill keeps rule and answer-bank values.
- 2026-12-16 — An application is logged only when the user submits after a Fill on that form (form submit event on a tracked form, or a click on a submit-like button; not "Send OTP", "Apply filters"…), or presses "Mark as applied" in the side panel. Leaving the page only adds its counts. Submitting the same form again within 24 h updates the record (validation errors), keeping status, notes and edited names.
- 2026-12-16 — Fill metrics are measured per page load in the content script and added up in `chrome.storage.session` (`apply:<tabId>`), so Google Forms sections and iframes count once each. Time runs from the first Fill click to submit; 30 min without activity starts a new measurement. Fields that already had a value before Fill are left out; "by you" counts fields the user typed, changed or cleared.
- 2026-12-16 — Company and role come from the page first (`lib/jobInfo.ts`: site selectors, then a single schema.org JobPosting), the AI's reading second, and can be edited in the Tracker. `jdText` is added with `jd.ts` in week 7.
- 2026-12-16 — Week 5 ships a simple Tracker list (names, status, metrics, delete, MVP gate); kanban, filters, notes and follow-ups stay in week 6.
- 2026-12-16 — Model cases: 47 (39 `classify_fields`, 8 `draft_open_answers` incl. PII stress), run with `TEST_API_KEY` set and `pnpm test:models --provider <id> --model <id> [--base-url <url>]`. `extract_jd` and `rewrite_bullet` cases are added with those prompts (weeks 7 and 8). A case may accept several types when the question is ambiguous; a failed call fails all its cases; any identity value in a logged prompt fails the run.
- 2026-12-16 — A partly valid AI answer is kept: if the model skips a question or one entry fails the checks, it is asked once more, and then the best set of valid entries is used; only the bad or missing fields stay "needs you" (each prompt's `salvage`). Entries with unknown fields, disallowed types, over-length text or facts that were not given are still dropped.
- 2026-12-16 — The AI sees short field ids (`f1`, `f2`…) instead of page ids, which models mistyped or skipped (e.g. `top|#edu-desc-<uuid>`); `runAiStep` maps them back.
- 2026-12-16 — Project folder moves from `~/Documents/Claude Code/Projects/ApplyMind` to `~/ApplyMind` (briefly `~/Projects/ApplyMind`): iCloud kept offloading files in Documents, which made builds and git hang.
- 2026-12-16 — The manifest has a public `key`, so the extension ID is always `cmegflfinjgmlhpiogmnomokiijcjbfb` and saved data no longer depends on the folder path. `APPLYMIND_PATH_ID=1 pnpm build` leaves it out, only to open data saved under an old path-based ID. The private half was never stored.
- 2026-12-16 — Backup export / restore (Settings → Backup) moved forward from week 6: all six tables plus Settings, never API keys. Restore checks every row with its Zod schema, writes in one transaction, replaces rows with the same id, reports damaged rows and keeps keys already saved in the browser. `applymind-backup-*.json` is gitignored. Clear all data stays in week 6.
- 2026-12-19 — Drafts use per-question parallel streaming requests with hedging (extends rule 5, which still applies to classification): one `draft_open_answers` request per open question, at most 3 at once (across tabs), so one failure affects only that question and each draft fills as soon as it arrives.
- 2026-12-19 — Draft request details (`lib/draftStream.ts`): `streamObject` with an idle timeout (stopped only when no chunk arrives for 10 s) and a 60 s hard cap per question. If the model has not sent its first chunk within 5 s, the same request starts on the next model in the chain (Settings → fallback model ids, comma-separated); the first that streams wins and the other is cancelled (logged as `cancelled`, not a failure). An invalid answer gets one retry with the problems appended; a busy single model one retry after Retry-After (≤ 5 s). Redaction, `assertNoPII`, the validator and the request log are unchanged.
- 2026-12-19 — Circuit breaker (`lib/breaker.ts`, state in `chrome.storage.session`): a model with 3 failures in 10 min is skipped for 15 min, for drafts and classification. Failures are timeouts, 429/5xx and network errors, counted once per call; wrong keys and bad answers do not count. A successful Test connection resets it.
- 2026-12-19 — Drafting starts as soon as the rules have run, for questions the rules already know are open (with past answers from the bank as context); matchRest reuses those requests. The JD summary joins with JD pinning in week 7.
- 2026-12-19 — What was sent has a Provider health card: per model, last 7 days, success rate, median time to first chunk (drafts) and median answer time; cancelled hedges and Test connection are left out.
- 2026-12-19 — When a provider rejects the model's JSON on its side (Groq's 400 "Failed to validate JSON… failed_generation", also passed through FreeLLMAPI/OpenRouter), the rejected answer is parsed locally and used if it passes our Zod schema and validator; otherwise that model is asked again in plain-text JSON (no server-side schema, "JSON object only" added to the prompt) for the rest of the call, and the JSON is extracted and checked locally (`lib/jsonMode.ts`). Our schema and validators still decide what is used.
- 2026-12-19 — Week 6 started while weeks 4–5 wait only on the user's live checks (10 applications, second model-case run); their code is done.
- 2026-12-19 — Merging answers keeps one answer's text and flags and stores the others' questions as `Answer.variants` (each with its embedding). The bank and the dedupe on save compare a form label with every wording and run the guard against the wording that matched. Variants from another embedding model are left empty and re-embedded. The dashboard warns before merging questions the guard says differ.
- 2026-12-19 — Editing an answer: a changed question is re-embedded on the next Fill; open answers are redacted as when saved; a short answer containing identity details is refused. Open answers stay draft-only (rule 7), so their toggle is disabled.
- 2026-12-19 — Duplicate warning (side panel): same company and role, ignoring case and punctuation, applied within 60 days, not counting this form. Clear all data deletes every table, `chrome.storage.local` (settings and keys) and `chrome.storage.session`, after a confirm dialog that suggests a backup first.
- 2026-12-19 — Profile experience, projects, certifications, languages and track summaries now have form editors (the JSON box is gone); track tags are checkboxes.
- 2026-12-20 — JD reading (`lib/jd.ts`, content script, once per page load): site adapter selector → a single schema.org JobPosting description → the largest block that reads like a JD (responsibilities / requirements / qualifications…) and contains no form. Pin JD reads it from every frame and keeps the longest; "Paste JD" pins pasted text.
- 2026-12-20 — Pinning runs `extract_jd` at once (JD text through redaction, so emails, phones and links never go out; capped at 12 000 characters); its result, a track guess from the role and any error live on the `pinnedJd` row. Terms whose words are not in the JD (allowing word forms) are dropped (`salvage`).
- 2026-12-20 — A pinned JD is used for 12 hours, on forms without their own JD or on the same job page; otherwise the page's own JD is used. Drafts get a company-free summary of the analysis (role, required, nice to have, location), or the first 1 500 characters of JD text when there is no analysis. Logged applications get `jdText`, and `track` + `matchScore` from the pinned analysis, never overwriting values already set.
- 2026-12-20 — Keyword matching (`lib/validator.ts`): profile skills + aliases + project tech of the chosen track (untagged items count for every track), a synonym table, and whole-word containment ("SQL databases" → SQL; "Java" never matches JavaScript; one-letter skills only match exactly). Score = must-have ×2 + nice-to-have ×1 over the maximum; plain keywords count only when the JD names neither. Missing terms are shown as "skills to learn", never added.
- 2026-12-20 — Resume import (Profile → Import from PDF): `pdfjs-dist` (added; loaded only by the dashboard, worker bundled) reads the text; name, email, phone and profile links are parsed locally and used, with the profile's identity, to redact the text before `parse_resume` (60 s budget). Entries whose text is not in the resume are dropped (`keepCopied`: short values must appear verbatim, bullets must share 80% of their words). The result is merged without changing anything the profile has (identity fields only when empty or TODO; TODO-only projects get the resume's details) and is saved only when the user presses Save.
- 2026-12-20 — Model cases: 3 `extract_jd` cases added (50 in all); synonyms count as matches, terms the JD does not ask for fail the case.
- 2026-12-22 — Tailoring (`lib/tailor.ts`): only bullets that already back up a matched JD keyword, but do not use the JD's wording, are sent, at most 4 per `rewrite_bullet` request. A bullet's allowed keywords must be backed by its own text, its job title or its project's tech list (same skill or a synonym), not by a skill listed elsewhere in the profile: moving a skill to a job where it was not used would be dishonest. Bullets with personal details are not sent.
- 2026-12-22 — Honesty check (`rewriteProblems` in `lib/validator.ts`, term lists in `lib/knownTerms.ts`): stricter than section 11.7. Skills and numbers must come from the bullet or its own facts, not just anywhere in the profile. It also refuses missing JD skills, the hiring company's name, any other new capitalised or oddly cased name, "50" turned into "50+", and added claims such as "led" or "expert". It runs inside `runTask` (one retry with the reasons) and again before anything is shown; refused rewrites are shown with the reasons and cannot be accepted. The user's own edits get the same check as a warning, not a block.
- 2026-12-22 — The review lives on the `pinnedJd` row (`tailoring`), so closing the side panel loses nothing. Originals stay in use until the user accepts or edits. Items tagged for other tracks are unticked by default and can be ticked. The summary, skills and education come from the profile unchanged; matched skills and projects are listed first.
- 2026-12-22 — PDF export (`lib/resumePdf.tsx`, `@react-pdf/renderer`, loaded on demand by the side panel only): the PDF is made before export so its page count can be shown. The contact header is added locally. Symbols Helvetica lacks are written out (₹ → INR). The stored `tailored` content has no identity; the stored PDF does.
- 2026-12-22 — A version is linked to the application logged for that JD: at export if it is already logged, otherwise when it is logged. An application's existing version is never replaced. Resume upload fields name the file to upload. `ResumeVersion.track` is "all" when no track is chosen.
- 2026-12-22 — Model cases: 4 `rewrite_bullet` cases added and 4 near-duplicate `classify_fields` cases removed, to stay at the spec's maximum of 50.
- 2026-12-22 — The two extra adapters for v1.0 are Greenhouse and Lever, ahead of Naukri and foundit in section 15: Naukri needs Assist mode (v2) and a login, and has no saved pages yet, while Greenhouse and Lever forms are public and could be checked live. Their EU hosts (`job-boards.eu.greenhouse.io`, used by e.g. Groww, and `jobs.eu.lever.co`) are included.
- 2026-12-22 — Text boxes that open a list (`lib/combo.ts`): menus such as Greenhouse's react-select only have options while open, so Fill opens each one briefly to read them, then picks by click. Search boxes (city) are typed into and a suggestion is picked only if it is the same place; it is shown yellow. If nothing fits, the box is emptied, because text that was not picked is discarded by the site. Focus events are sent by hand when the side panel has the focus.
- 2026-12-22 — Fixes for every site found on live forms: checkboxes sharing a name are one question; work-permit, visa and employment-agreement questions are never answered from the profile; "my / your consent" counts as consent; lists of more than 60 options are not sent to the AI.
- 2026-12-22 — Insights uses `recharts`, loaded only with that page. "Moved forward" means assessment, interview or offer. Skills to learn are counted from exported resumes, once per job.
- 2026-12-22 — The Assist mode switch is hidden in Settings until the feature exists (v2). E2E tests run 4 at a time. Dev dependency `gifenc` added: `pnpm demo` records the README GIF from made-up data.
- 2026-12-22 — Groq: drafts are streamed as plain-text JSON and checked locally, because Groq does not support its schema mode with streaming (its docs); gpt-oss models get `reasoning_effort: 'low'`. On any provider, a 400 about `response_format` / `json_schema` now switches that model to plain-text JSON instead of failing. Provider health lists why requests failed.
- 2026-12-25 — Prompt changes after the Groq model-case run: a question the facts answer only in part gets a short, lower-confidence draft instead of an empty one (draft_open_answers v1.3.0); the most specific type wins over `yes_no_generic` (classify_fields v1.2.0); rewrites change as few words as possible, and a retry quotes the refused text (rewrite_bullet v1.1.0). "Can you start right away / immediately" is now matched by a rule. No case or pass mark was changed; `extract_jd` scoring now compares terms in the same direction as the app (profile skill "RAG" matches the JD term "RAG pipelines"), which was a scoring bug.
- 2026-12-25 — Second round after the Groq re-run (45/50): the model-case runner now sends one draft request per question, as the app has done since 2026-12-19 (it still batched six). draft_open_answers v1.4.0 has an example of a partly answered question; classify_fields v1.3.0 says when a question is about moving to a named place; rewrite_bullet v1.2.0 says how many characters to cut on a retry and to keep one keyword if all do not fit.
- 2026-12-25 — For v1.0 the second model-case run may be a model from another company on the same provider (Qwen on Groq) instead of a second provider (section 16): the owner uses Groq only, and the aim is that the prompts do not depend on one company's model. The release notes say which provider was tested.
- 2026-12-25 — The owner then chose to skip that second run: v1.0 ships with the current prompts tested on one model only (`openai/gpt-oss-120b` on Groq, 49/50), which does not meet section 16's two-provider rule. The release notes state this.
- 2026-12-25 — v1.0.0 is published on the owner's word that it works on real applications, before the MVP-gate numbers (10 applications, median under 10 minutes) are recorded.
- 2026-12-25 — Passwords, one-time codes, CAPTCHA and card fields are never scanned, filled, tracked or saved (`lib/secrets.ts`); Aadhaar, PAN, passport and bank numbers are shown as "needs you" but never saved. v1.0.0 saved a password typed on a target site as an answer: database version 2 deletes such rows, and restoring a backup skips them. Site search boxes are not scanned.
- 2026-12-25 — Rule safety: profile facts never answer a question that wants prose (`asksForWriting`), another person's or an organisation's details, one semester, or a degree level the question does not name. Education values follow the level in the label. Amounts are never filled when the form names another currency. C, C++ and C# are different options.
- 2026-12-25 — Yes/no questions that mention a profile fact ("Is your CGPA above 7?") are `yes_no_generic`. `lib/yesNo.ts` answers work mode, where you live, joining time, CGPA cut-off and finished degree from the profile, always as a yellow suggestion, and stays silent when the question says more than it can check. The rest goes to the bank and the AI as before.
- 2026-12-25 — Field types `country` and `phone_country_code` added (identity, never sent to the AI). `identity.country` is optional: an Indian state implies India.
- 2026-12-25 — Assist mode (section 8.6, `lib/assist.ts`) runs only after a Fill on that form, and on the next page of the same form. The chip ignores clicks made by page scripts (`isTrusted`), so a page cannot make ApplyMind fill it. New questions are also tracked, so answers typed by hand are learned. A box re-used for another question gets a new field id (`~2`), and its earlier answer is kept.
- 2026-12-25 — Ashby (`jobs.ashbyhq.com`) added ahead of Naukri, foundit and Workday: its forms are public and could be checked live. Naukri's question panel still has no adapter, because its markup cannot be seen without a login and none was guessed; Assist mode covers it generically and is untested there.
- 2026-12-25 — Toggle-button questions (`role="group"` with `aria-pressed` buttons) are scanned as radios on every site. Prompt placeholders ("Type here…") are never labels.
- 2026-12-25 — Revert all reports questions whose site does not let a value be removed (Greenhouse's Country list) instead of counting them as reverted.
- 2026-12-25 — Keyboard shortcut Alt+Shift+F (`commands` in the manifest) and a toolbar badge with the number of fields that need the user. "Accept short answers" in the side panel leaves out AI-written text on purpose. `chrome.storage.local` is limited to trusted contexts, so content scripts cannot read the API key.
- 2026-12-25 — v2.0 work happens on the local branch `improve/v2.0`, one commit per phase, never pushed without the owner's word.
- 2026-12-25 — Drafts get the honesty check too (`draftProblems` in `lib/validator.ts`): every skill, number, claim ("led", "expert"…) and well-known employer must be stated in the facts that were sent or in the question. The job text backs up nothing, except the hiring company's name. One retry with the reasons, then the draft is dropped without asking a fallback model, and the field's note says why. draft_open_answers v1.5.0 tells the model the same; it needs a new model-case run. Limit: a skill the question names is allowed, so a draft can still overstate experience with it; the user reviews every draft.
- 2026-12-25 — Each question gets at most 10 facts instead of the profile's first 25 (`lib/draftFacts.ts`), ranked by the question, then the job, then the pinned JD's track. The degree and the skills list are always sent, and a bullet never goes without its job or project.
- 2026-12-25 — The page's JD is read again when the address, company, role, title or main heading changes, and a miss is never remembered (`createJdReader` in `lib/jd.ts`). If the next step of the same job's form shows no JD, the one already read is kept.
- 2026-12-25 — Deleting an application or answer can be undone for 8 s (`lib/undo.ts`, `components/UndoBar.tsx`). The row is deleted at once and kept in memory only, so closing the dashboard makes the delete final. Several deletes in a row are undone together. Merging answers and deleting resumes have no Undo.
- 2026-12-25 — Skills named in experience and project bullets count towards the match score, for the bullet's track, and "retrieval-augmented" means RAG. A longer JD phrase ("RAG pipelines") matches when every skill it names is backed, so "GitHub Actions" is not covered by Git. Match scores can therefore be higher than in v1.1; scores already saved are not recalculated.
- 2026-12-25 — v2.0 look: every colour is a token in `assets/tailwind.css`, written once as `light-dark(light, dark)`; `tests/unit/theme.test.ts` checks the contrast of each pair and that no component names a colour itself. The marks on the job page (`lib/filler.ts`, `lib/assist.ts`) keep their own colours until Phase 3.
- 2026-12-25 — Theme (`settings.theme`: system, light or dark; `lib/theme.ts`) applies and saves as soon as it is picked. A copy in `localStorage` lets a page open in the right theme before `chrome.storage` answers.
- 2026-12-25 — Font: Anek Latin (`@fontsource-variable/anek-latin`, a build-time package, SIL Open Font License, named in `NOTICE`), bundled so nothing loads from the web. The body font is set outside Tailwind's layers, because Chrome's own style for extension pages wins over layered rules.
- 2026-12-25 — Shared controls (`components/ui/`) are built on native elements: `<dialog>` for dialog and drawer, the `popover` attribute for menu and tooltip, radio buttons for the segmented control. Dialogs replace `window.confirm`. `tests/gallery` shows every control on one page for `controls.spec.ts` and is not part of the extension.
- 2026-12-25 — The form strip (`components/FormStrip.tsx`) shows one mark per field. It is in the popup and the side panel; Tracker rows get it in Phase 4, when applications start to store their marks.
- 2026-12-25 — Internal names are turned into words only in `lib/labels.ts`. "MVP gate" is called "Your fill time" on screen. Stored values are unchanged.
- 2026-12-25 — Browser tests and the demo recorder build into `.output/chrome-mv3-test` (`APPLYMIND_OUT`), so they never replace the build loaded in Chrome. `pnpm icons` draws the PNG icons from `assets/icon.svg`.
- 2026-12-25 — Try again, Shorter and Longer (`redraftField`) go through `draftQuestion` like the first draft: the text on the page is redacted and sent as `current`, which backs up no claim. A new draft stays a suggestion; a refused one, or a text the user changed meanwhile, leaves the form as it is. draft_open_answers v1.6.0, rewrite_bullet v1.3.0: both need a new model-case run.
- 2026-12-25 — The honesty check uses its own skill ids (`claimId` in `lib/validator.ts`): version control / GitHub, CI / CI/CD, experimentation / A/B testing and APIs / REST APIs count as the same skill for the match score, but not as the same claim. A keyword is offered for a bullet only under the stricter ids. Git and GitHub still count as one.
- 2026-12-25 — "Assisted", "helped" or "supported" may not become "built", "designed", "architected" or "drove", in bullets and in drafts. A bullet that itself says both ("Supported 40 users and built a dashboard") may keep both in the same order; a draft may say "built" only if a fact says it without help.
- 2026-12-25 — Fill and Pin JD always read the JD from the page again; only metrics reports use the last reading. If the next step of the same job's form shows no JD, the one already read is kept. A pinned JD is no longer used on the same address when the page shows a clearly different JD (fewer than 60% shared words).
- 2026-12-25 — When the matching model cannot load, the side panel says so and saved answers are used only for questions worded the same (case and punctuation ignored; C and C++ stay different). The guard still runs.
- 2026-12-25 — Review shortcuts (`lib/reviewKeys.ts`) ignore every focused control, so each field starts with the focus on its heading. Uploads and consent boxes are only confirmed in the review ("Done, next"); background refuses to set them.
- 2026-12-25 — Fill again keeps the marks of fields that still hold what ApplyMind put there; before, they all turned into "left as is".
- 2026-12-25 — `pdfjs-dist` is reached only through `lib/pdfjs.ts` with dynamic imports: the dashboard's resume import and the side panel's Resume tab, which is not mounted before it is opened.
- 2026-12-29 — Page marks (`lib/pageMarks.ts`) are drawn in one layer outside `body` (a shadow root), so the form's own content is not touched. On the field itself only the outline, `data-applymind-status` and `aria-description` (the source, for screen readers; it replaces the `title` tooltip) are set, and Revert all puts the `style` attribute back letter for letter. A mark takes the z-index of its field's layer, so sticky headers cover it. Known limit: inside a native modal `<dialog>` only the outline shows.
- 2026-12-29 — Light or dark marks are chosen per field from the background behind it (on a picture or gradient, from the text colour), with the same colours as the interface (`theme.test.ts` checks they match). Yellow alone is too faint on a light page, so "check it" is a dashed ink outline there.
- 2026-12-29 — The Assist chip prefers a place where it hides no text (above, right, below, left). Tab goes from an empty new field to the chip once per offer, then on through the form; Escape dismisses it. It still ignores clicks made by page scripts.
- 2026-12-29 — Popup: one main button that is always the next step (add profile, turn on for this site, Fill this form, Review N fields, or the "Ready to submit" text), with Fill again, Revert all, side panel and dashboard as plain rows below.
- 2026-12-29 — Whether a fill is running is asked from background (`fillRunning`, in memory), never read from `stage:<tabId>` in session storage: a fill cut off by a reload can leave that behind, and the popup then stayed on "Filling…". The popup also opens when the profile cannot be read.
- 2026-12-29 — An application stores the form strip as marks only, no labels or values, taken from the edit tracker at submit, so it agrees with the counts: solid = kept as filled, yellow = suggested and not changed, hollow = left to the user (typed, changed or blank), dash = had a value before. Older applications show "7 of 10 filled" instead.
- 2026-12-29 — Status history starts with v2.0. For an older application the first change also adds its old status: "applied" with the day it was sent, anything else as "date not recorded". A status changed again within a minute is treated as a slip and not kept.
- 2026-12-29 — Applications added by hand (`manual`) have a source (LinkedIn, Email, Referral…) as their `site` and no fill numbers. They count in Insights' totals and response rates, not in the fill time, the auto-fill rate or the 10-application goal. Filling the same link within 24 h turns the entry into a measured one. Only http(s) links are ever shown as links.
- 2026-12-29 — `#/tracker/<id>` opens that application's drawer, so Home can link to it and Back closes it. Text in the drawer is saved while it is typed. The drawer closes before a delete, so Undo is within reach.
- 2026-12-29 — Undo also covers Done and In 3 days on Home, because the row leaves the list. The board folds Rejected, Ghosted and Withdrawn; cards can still be dropped on them. Search on Home waits for quick search (Phase 6). "Your fill time" sits below the Tracker table until then.
- 2026-12-29 — Mark as applied removes the pinned JD (owner's request), after the application has taken over its text, score and resume. If logging fails the pin stays. A submit noticed on the page does not unpin.
- 2026-12-29 — From the owner's first try of Phase 4: HTML codes in job names ("AI &amp; Data") are decoded when read, and names already saved are repaired when the dashboard opens (not a database version, so older builds still open the data). A form with more than 28 fields shows one mark and a number per state in a row; the drawer keeps the full strip. An application whose page names no job takes company and role from the pinned JD that applies to it.
- 2026-12-29 — Fill order, after the owner found it slow: plain boxes → menus are opened to read their options → menus are picked → answer bank (`matchBank`, its own message, so saved answers do not wait for the AI) → search boxes (city…) → AI (`matchRest`, already running since the bank step) → drafts. On an 88-field test page with 24 menus and 3 searches without a match, the last plain box went from 14.6 s to 0.05 s and the saved answer from 20.8 s to 1.3 s with the model loaded (3 s fake AI). A plain box that a menu pick empties is filled again once. Text typed while a fill runs is never overwritten.
- 2026-12-29 — Waiting on widgets: check every 10 ms until the widget reacts instead of fixed waits. A search without suggestions is given up after 2.5 s (was 4 s), or 0.8 s when the list says "No results". The matching model is loaded when the popup or side panel opens (only if it is already on the computer), and each question wording is embedded once per browser session. Page marks are measured together, then moved together.
- 2026-12-29 — Long dropdowns with a search (`pickFromList` in `lib/combo.ts`): after typing, the list is watched until the *wanted* option is there, not just any option, because the old options stay on screen while the site loads (4 s, or until the list has not changed for 2.5 s; this replaces the 2.5 s / 0.8 s limits above). A click that did not take (the list was redrawn) is repeated, up to 3 times. A menu that does not show the profile's answer among its first options is searched for it (`FillDecision.wanted`; country, dial code, city, state, college, degree, branch).
- 2026-12-29 — Countries (`lib/countries.ts`): "India", "IND", "IN", "+91" and "IND (+91)" are the same answer, and a list is searched with each of them in turn. Such a pick is "filled"; a place of the same name is still "check it". "Country Phone Code" is a dial code, not the phone number.
- 2026-12-29 — Plain inputs that only have `aria-autocomplete` or `aria-haspopup="listbox"` are treated as search boxes too; when nothing fits, the typed text stays and is marked "check it". Lists opened from a button (`role="combobox"` on something that is not an input) are not searched yet.
- 2026-12-29 — Answers that follow from the profile (owner's request). Rules first: citizenship (`identity.nationality`, else suggested from the country, because living somewhere does not prove it), age, time zone and currency (`lib/infer.ts`), and yes/no on citizenship, languages, skills, minimum age, student and fresher (`lib/yesNo.ts`). They stay silent when the question says more than can be checked, and a skill or language that is not listed is never answered with "No".
- 2026-12-29 — Options worded differently: India = Indian = Indian citizen, Male = Man = M, B.Tech = Bachelor of Technology = Bachelor's degree. An option that names another subject or people ("Bachelor of Arts", "American Indian", "Overseas Citizen of India") is never taken instead.
- 2026-12-29 — New AI task `answer_from_facts` v1.0.0: one batched request per form, next to `classify_fields`, for short and multiple-choice questions that rules and the bank left open. It gets at most 20 non-identity facts. Each answer must name the fact it rests on, is checked (exact option, given fact, no unbacked skill, number or claim), and is always a yellow suggestion with its reason. Never asked: legal status, visa, identity, health, pay, convictions, referrals, dates, relocation, "how many years" (`answerableFromFacts`). 6 model cases added, so the maximum is now 60.
- 2026-12-29 — `classify_fields` sees no facts about the user, so an option it picks for a yes/no question is only suggested (before: filled when confident), and never used for personal questions.
- 2026-12-30 — Profile edits are a draft until Save (`#/profile/<section>`). Leaving the page with unsaved edits asks first (Stay, Leave without saving, Save and leave), and so does an answer being edited (`lib/leaveGuard.ts`); closing the tab uses Chrome's own question. Moving between Profile sections keeps the draft. Undoing an edit by hand counts as no change.
- 2026-12-30 — `findProfileTodos` also lists empty contact basics, no education, a missing end year, start month or score, and jobs or projects without bullets or with empty ones. No jobs or projects at all is fine. Save is blocked only by what the forms cannot use (`profileProblems`) and goes to the first such field. Rows never filled in are dropped on Save, and first and last name come from the full name when left empty.
- 2026-12-30 — A score of 0 means "not entered": it is no longer filled into forms or used for CGPA cut-off questions. Before, a resume without a CGPA put 0 in the profile and in forms.
- 2026-12-30 — Resume import (`resumeItems`) lists every new item with a tick box. Entries without a start month or end year are offered and marked, where they used to be dropped without a word. Without a working AI, the name and contact details are still read locally and offered. `parse_resume` itself did not change.
- 2026-12-30 — Importing a profile file over an existing profile waits for Save (before, it replaced the profile at once).
- 2026-12-30 — Reordering (`components/ui/sortable.tsx`) uses native drag and drop plus up and down buttons, and tags (`components/ui/tags.tsx`) a plain input, so there is no new package. Month and date boxes are the browser's own.
- 2026-12-30 — Duplicate suggestions (`duplicatePairs`): similarity of at least 0.85, or 0.65 with the same answer (true paraphrases score 0.65 to 0.78), same wording when not embedded yet, and the guard must pass. "Keep both" is remembered in `Answer.notSameAs`. Merging has Undo now.
- 2026-12-30 — Every AI request is logged with the form or job it was for (`FormRef` in `lib/sentLog.ts`: the same key the Tracker uses for a form, and the job's name). It is not part of the prompt. "What was sent" groups by it; connection tests and resume imports have their own groups, and older requests are under "Earlier". A group takes its name from the application, if the form became one.
- 2026-12-30 — In "What was sent" the fixed instructions are shown apart from the text about the form, and only placeholders in that text count as "held back": the instructions mention placeholders as examples. The page loads 300 requests at a time.
- 2026-12-30 — Resumes are compared line by line (`lib/compare.ts`): a changed line is put next to the one it is most like (at least 40% shared words), and only the words that differ are marked, with a highlighter and an underline. Lines that are the same are hidden until asked for. Page pictures are drawn when they come into view.
- 2026-12-30 — Insights starts with the last 4 weeks in sentences (`whatChanged`). They are compared with the 4 weeks before only when both have at least 3 filled forms, and "moved forward" is never compared, because dates of status changes are only known since v2.0.
- 2026-12-30 — Settings has five sections (`#/settings/<section>`). Everything applies as soon as it is changed, except AI, which waits for Save or Test connection and asks before unsaved edits are lost. Saving AI writes only its own settings. Sites can be turned off by address, not only from the side panel.
- 2026-12-30 — Quick search (Ctrl/Cmd+K, or the button in the side list) covers pages, their sections, applications and answers, on this computer only. It does not open while another dialog is open.
- 2026-12-30 — The shared dialog reports Escape, the close button and the backdrop at once instead of waiting for the browser's `close` event, which comes a few milliseconds late: a dialog opened again in between used to close itself.
- 2026-12-30 — Dev dependency `axe-core` added: `tests/e2e/a11y.spec.ts` checks every screen, dialog and side panel state in both themes (WCAG 2.2 AA and best practices), and that nothing sticks out sideways at 640 and 400 pixels (dashboard; 640 is a 1280 window at 200%) and at 320 and 240 (side panel), with very long names. It is only used in tests.
- 2026-12-30 — Below 768 pixels the dashboard's side list becomes a bar on top with the pages in a menu. Keyboard users can skip past it, and the tab title names the page. The Tracker table scrolls sideways inside its own frame there.
- 2026-12-30 — A screen that fails to draw shows "This page stopped working" with a way to load it again (`components/ErrorBoundary.tsx`), and the other dashboard pages still work. The browser tests now fail on any error in our own pages: a crash in Phase 6 (leaving the resume comparison) went unnoticed because "this is gone" is also true on a blank page.
- 2026-12-30 — Upgrade checked once by hand-run test: a browser profile filled by the v1.1.0 build opens in this one with every row unchanged (except names with HTML codes, which are repaired), and v1.1.0 can still open it afterwards. The manifest is the same as in v1.1.0.
- 2026-12-30 — v2.0.0 is prepared at the owner's request before Phases 5 to 7 were tried on real data; the release notes say so. The version is 2.0.0 and `improve/v2.0` is merged into the local `main`; the tag, the push and the GitHub release wait for the owner's word.
- 2026-12-13 — Draft facts describe the degree by date: a course whose end year has passed, or ends this year and it is July or later, is "Completed <degree> in <year>" (certificate pending does not matter); otherwise "<degree> student, graduating in <year>".
- 2026-12-13 — A draft the AI wrote is used (yellow) whenever the question is open or the AI could not classify it; it is dropped only when the AI names a known type with no profile value (salary, how you heard…), because only the user knows those. `usedFacts` are compared ignoring case, spacing and trailing punctuation so formatting slips do not throw away the whole answer.
- 2026-12-13 — Failed AI calls log the provider's raw error (name, HTTP status, message, body; never the key) next to the plain-words message, and a timeout is only reported when our own 30 s timer fired.

---

## 22. Progress

Claude Code: tick items as they are completed and note anything left over.

- [x] Week 1 — Foundation — done 2026-12-13 (typecheck clean, 87 unit tests pass, `pnpm build` OK; user confirmed the extension loads unpacked and Test connection succeeds with a Gemini key).
  - Done: WXT scaffold, all six entrypoints, Dexie schema (6 tables), Zod schemas, typed messages, Settings page + Test connection, "What was sent" page, Profile import/edit with TODO warning, full field-type taxonomy with rules + profile resolvers, `classify_fields` and `draft_open_answers` prompt specs.
  - Left over: Settings Export/Import/Clear (week 6); form editors for experience/projects (week 6).
- [x] Week 2 — Basic autofill (SITE_1, SITE_2) — code done 2026-12-13 (typecheck clean, 145 unit tests, 5 e2e tests pass in Chromium with the built extension: 2 synthetic pages + 3 real saved pages — a Google Form, an Internshala easy-apply form and the Internshala resume editor). User confirmed 2026-12-13 that a live fill on the real Google Form filled the choice buttons.
  - Done: `scanner.ts` (native + ARIA widgets, shadow DOM, label chain, stable ids), `formatter.ts` (LPA/₹/monthly, notice ranges, dates, option matching, phone, CGPA↔% as suggestion), rule matching in `matcher.ts`, `filler.ts` (native setter + events, ARIA clicks, outlines + tooltips, Revert all), adapters `sites/internshala.ts` and `sites/googleForms.ts`, popup Fill/Revert, side panel Fill/Revert/Disable on this site + per-field list.
  - Fixed after the real pages: example placeholders ("eg. …") no longer act as labels; validation-error labels ignored; pre-selected "Select…" options count as empty; jQuery Chosen/Select2 selects are scanned; number words in options ("One month"); "State/Region", "When do you want to start…", "How long … internship"; Google's "Record <email>…" checkbox is consent; bare "Start date" no longer means availability; identity types never apply to checkboxes; ARIA widgets that do not respond are reported as needs-you.
  - Left over: on the resume editor, school-section fields ("Year of completion", "Board") lack section context; open and unknown questions wait for the LLM step (week 3).
- [x] Week 3 — LLM mapping and capture — code done 2026-12-13 (typecheck clean, 202 unit tests, 5 e2e tests pass; AI calls tested against a mock model). User confirmed 2026-12-13 on a live Google Form with Gemini: unknown questions classified in one call, drafts filled, no identity values in "What was sent", a newly answered question saved to the Answer bank (open answers draft-only with {COMPANY}).
  - Done: `redact.ts` (identity values, +91/spaced phones, emails, URLs and profile handles, DOB formats, pincodes, `assertNoPII`, `{COMPANY}` removal), `runTask` (redact → assertNoPII → generateObject at temperature 0 with 30 s timeout → deterministic validation → one retry with the problems appended → typed failure), OpenRouter ZDR, the batched `fill_form` prompt (classify + drafts in one call), `aiStep.ts` (what goes to the AI; values for known types still come from the profile; options must be one of the form's options; drafts always yellow), edit tracker + flush on submit / submit-like click / pagehide / Save answers, answer creation and update (identity never stored; open answers draft-only with company and name removed; locked answers kept), side panel staged status + Accept / Edit / Clear per field + Save answers, read-only Answer bank page.
  - Left over: application logging and metrics (week 5); model-case suite (week 5).
- [ ] Week 4 — Answer bank brain — code done 2026-12-13 (typecheck clean, 239 unit tests, 5 e2e tests; real local embeddings verified in Chrome with `pnpm test:embed`). Waiting on: a live check — answer a custom question on one site, then see it filled from the bank on another.
  - Done: offscreen document running `Xenova/all-MiniLM-L6-v2` (q8, WASM, ONNX runtime bundled), `embed.ts` (one batch per form, offscreen created on demand), `guard.ts` (qualifiers, education levels, numbers, ~100 places, company names) with 27 cases, `bank.ts` (≥ 0.85 fill, 0.70–0.85 suggestion, guard must pass, open answers never filled but passed as draft context), dedupe on save (≥ 0.92 + guard), automatic embedding of older answers, Re-embed all, side panel stage "Loading local embeddings (first time only)".
  - Left over: Assist mode (multi-step forms) moves to v2 — Naukri is not one of the first two sites (section 8.6 / week 4 note).
- [ ] Week 5 — Metrics and MVP gate — code done 2026-12-16 (typecheck clean, 294 unit tests, 7 e2e tests). Waiting on the user: model cases ≥ 90% on 2 providers (live keys), and 10 real applications with a median fill time under 10 minutes.
  - Done: `metrics.ts`, application logging on submit / Mark as applied, `jobInfo.ts`, Tracker list with the MVP gate, model-case files + scoring + `pnpm test:models`.
  - Model cases, run 1 of 2 (2026-12-16): gemini-robotics-er-2-preview (Google, through FreeLLMAPI) 47/47, no identity value in any prompt. Run 2 must be a model from another company (e.g. Llama on Groq): the same Google model family through another route does not test cross-model consistency.
  - Model cases, run 2 (2026-12-25): openai/gpt-oss-120b on Groq 44/50 (88%), below the 90% needed; no identity value in any prompt. The causes were fixed the same day (see Decisions log). Re-run on the fixed prompts: 45/50 (90%, exactly the pass mark); three empty drafts led to a second round of fixes. Final run on those prompts: 49/50 (98%), no identity value in any prompt — Groq passes.
  - Left over: the MVP-gate numbers. On 2026-12-25 the owner reported using it on real applications and that it works well, without a count or median fill time. The second model-case run was skipped by the owner (2026-12-25).
- [ ] Week 6 — Dashboard — code done 2026-12-19 (typecheck clean, 327 unit tests, 9 e2e tests). Waiting on: the user trying the new dashboard pages.
  - Done: Tracker table + kanban (drag or status menu), filters by status / site / track / text, notes, follow-up dates with a due-today banner, track per application, resume link (when versions exist), MVP gate; Answer bank search, edit, delete, merge (with variants), lock, needsConfirm, draftOnly, Re-embed all; backup export / restore (2026-12-16) and Clear all data; What was sent with Provider health (2026-12-19); side-panel duplicate warning; form editors for experience, projects, certifications, languages and summaries.
- [x] Week 7 — JD and matching — code done 2026-12-20 (typecheck clean, 345 unit tests, 9 e2e tests; the JD reader finds the JD on the real saved Internshala page). User confirmed 2026-12-22 that it works live.
  - Done: `jd.ts`, site JD selectors, Pin JD / Paste JD / Unpin in the side panel, track choice, `extract_jd` (v1.0.0), deterministic matching with synonyms in `validator.ts`, match score, matched and missing skills, JD context for drafts, JD text / track / match score on logged applications (shown in the Tracker), `parse_resume` (v1.0.0) PDF import with local identity parsing and a copied-text check, 3 extract_jd model cases.
- [ ] Week 8 — Tailoring and export — code done 2026-12-22 (typecheck clean, 385 unit tests, 10 e2e tests, one of which tailors and exports against a fake local AI server). Waiting on: the user tailoring a resume for a real JD with a live model, and checking the PDF.
  - Done: `rewrite_bullet` (v1.0.0) with length budget, honesty check, side-panel review with word diff, accept / edit / use original, one-column ATS PDF with page count and a warning above 1 page, ResumeVersion saving and linking to applications, Resumes page (download again, delete, compare two side by side), 4 rewrite_bullet model cases.
- [x] Week 9 — Ship — code done 2026-12-22 (typecheck clean, 401 unit tests, 13 e2e tests; Greenhouse, Groww and Lever forms filled and reverted live with sending blocked).
  - Done: Greenhouse and Lever adapters with synthetic fixtures, Insights page, README with demo GIF and privacy table, `docs/release-v1.0.0.md`, `docs/linkedin-post.md`, history scan (no keys or contact details).
  - Released as v1.0.0 on 2026-12-25 at the owner's request; the repo is public from then on. Date of birth and marks were removed from this file and the whole history first. Not in v1.0: Naukri, foundit and Workday adapters, Assist mode.
- [x] v1.1 — code done 2026-12-25 released as v1.1.0 the same day (typecheck clean, 494 unit tests, 16 e2e tests including the local embedding one; live Ashby, Greenhouse and Lever forms filled and reverted with sending blocked).
  - Done: password fix with cleanup of old data, rule safety, yes/no answers, Assist mode, Ashby adapter, shortcut, badge, show-on-page and accept-short-answers in the side panel.
  - Waiting on: the user trying Assist mode on a real multi-step form (Naukri, Google Forms with sections). Left over: Naukri, foundit and Workday adapters (need saved pages from a signed-in account).
- [ ] v2.0 — redesign, on the local branch `improve/v2.0`.
  - Phase 0 (fixes) — code done 2026-12-25 (typecheck clean, 512 unit tests, 16 e2e tests; the 2 opt-in embedding tests were not run). Done: honesty check for drafts, most relevant facts, current JD, Undo for deletes, skills in bullets.
  - Model cases (2026-12-25, with draft_open_answers v1.5.0): openai/gpt-oss-120b on Groq 50/50 (100%). One model only, as for v1.0.
  - Phase 1 (foundation) — code done 2026-12-25 (typecheck clean, 565 unit tests, 19 e2e tests; the 2 opt-in embedding tests were not run). Done: colour tokens with dark mode and a switch in Settings, Anek Latin, rebuilt and new shared controls, form strip and status marks, plain names, new icon and wordmark; every page moved onto them.
  - Phase 2 (side panel) — code done 2026-12-25 (typecheck clean, 604 unit tests, 25 e2e tests including the real local embeddings). Done: Fill / Job / Resume tabs, one main button, review one by one with shortcuts and the form's own options, live strip while filling, new drafts, score breakdown, live PDF preview, clear states, stricter honesty check, fresh JD, fallback without the matching model.
  - Model cases (2026-12-25, draft_open_answers v1.6.0, rewrite_bullet v1.3.0): openai/gpt-oss-120b on Groq 48/50 (96%), no identity value in any prompt. Both misses were rewrites over the length limit, which the app refuses. rewrite_bullet v1.3.1 shortens the "assisted" rule (the honesty check enforces it) and puts the length limit last; Run with it: 49/50 (98%), rewrite_bullet 4/4, no identity value in any prompt; the one miss ("Can you start right away?") is answered by a rule in the app before the AI is asked.
  - Phase 3 (popup and job page) — code done 2026-12-29 (typecheck clean, 617 unit tests, 29 e2e tests including the real local embeddings; the similarity probe was not run). Done: popup with strip, one main button and what is missing; thin outlines with corner marks and the source on hover or focus, on light and dark pages; chip in the same style, in the Tab order; Revert all leaves the page's HTML exactly as it was.
  - Phase 4 (Home and Tracker) — code done 2026-12-29 (typecheck clean, 631 unit tests, 33 e2e tests including the real local embeddings; the similarity probe was not run). No prompt changed. Done: Home as the first page (follow-ups, profile gaps, recent applications, first-run checklist), Tracker with five columns, drawer with status history, board with folded closed statuses, adding by hand, quick follow-up choices, form strip per application.
  - After Phase 4 (2026-12-29, from the owner's tries on real forms): faster fill order, long dropdowns that load after typing, countries in any wording, answers that follow from the profile, `answer_from_facts`.
  - Model cases (2026-12-29, with answer_from_facts v1.0.0): openai/gpt-oss-120b on Groq 56/56 (100%), no identity value in any prompt. One model only, as for v1.0.
  - Phases 2 to 4: the owner tried them on real applications and confirmed on 2026-12-29 that they work, including the country code list and citizenship. Not confirmed yet: Try again, Shorter and Longer with a live model, and the chip on a real multi-step form.
  - Phase 5 (Profile and Answer bank) — code done 2026-12-30 (typecheck clean, 742 unit tests, 40 e2e tests including the real local embeddings; the similarity probe was not run). No prompt changed. Done: section list with what is missing, tag, month and date inputs, reordering, Save bar and leave question, resume import item by item, Answer bank as list and detail with filters, duplicate suggestions and Undo for merges.
  - Phase 6 (Resumes, Insights, What was sent, Settings, quick search) — code done 2026-12-30 (typecheck clean, 755 unit tests, 43 e2e tests including the real local embeddings; the similarity probe was not run). No prompt changed. Done: page pictures and a comparison that marks the changed words, what changed in the last 4 weeks, fill time moved from the Tracker, requests grouped by form with held-back details marked, Settings in five sections with AI in three steps, quick search.
  - Phase 7 (finish) — code done 2026-12-30 (typecheck clean, 755 unit tests, 48 e2e tests including the real local embeddings; the similarity probe was not run). No prompt changed. Done: accessibility checks on every screen, small windows and 200% zoom, long names, error screen, new README pictures and demo, draft release notes for v2.0.0.
  - All seven phases are built. Waiting on the user: Phases 5 to 7 on real data (a real resume PDF with a live model above all), then the release: tag, push and publish `docs/release-v2.0.0.md` with the zip.
