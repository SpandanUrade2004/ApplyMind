// @vitest-environment jsdom
// Week 7: JD reading, extract_jd checks, keyword matching, pinned-JD use, resume import.
import { existsSync, readFileSync } from 'node:fs';
import { MockLanguageModelV4 } from 'ai/test';
import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { createJdReader, readJd } from '@/lib/jd';
import { PIN_FRESH_MS, draftContext, jdForDrafts, pinApplies, withJd } from '@/lib/jdUse';
import { runTask } from '@/lib/llm';
import { buildApplication, startSession } from '@/lib/metrics';
import { parseProfileJson } from '@/lib/profile';
import { extractJdPrompt } from '@/lib/prompts';
import { keepCopied, type ParseResumeOutput } from '@/lib/prompts/parse_resume';
import { assertNoPII, makeRedactor } from '@/lib/redact';
import { addResumeItems, identityForRedaction, parseIdentity, resumeItems } from '@/lib/resume';
import { DEFAULT_SETTINGS } from '@/lib/schemas';
import { pickAdapter } from '@/lib/sites';
import type { PinnedJd, Profile } from '@/lib/types';
import { canonical, findTerm, guessTrack, jdSummary, matchKeywords, profileTerms } from '@/lib/validator';

const parsed = parseProfileJson(readFileSync('data/profile.example.json', 'utf8'));
if (!parsed.ok) throw new Error('profile');
const base = parsed.profile;
const profile: Profile = {
  ...base,
  skills: [
    { name: 'Python', aliases: [], group: 'lang', tracks: [] },
    { name: 'JavaScript', aliases: [], group: 'lang', tracks: ['ai_engineering'] },
    { name: 'SQL', aliases: ['MySQL'], group: 'data', tracks: ['data_science'] },
    { name: 'Machine Learning', aliases: [], group: 'ml', tracks: [] },
  ],
  projects: [{ id: 'p', name: 'EventFlow', tech: ['React', 'Node.js'], bullets: [], tracks: ['product'] }],
};
const doc = (html: string) => new DOMParser().parseFromString(html, 'text/html');
const JD_BODY = 'About the role\nYou will build ML models. Requirements: Python, SQL and Tableau. '.repeat(5);

describe('readJd', () => {
  it('prefers the site selector, then a single JobPosting, then a JD-like block without a form', () => {
    const site = doc(`<div class="internship_details">${JD_BODY}</div><div>${JD_BODY}x</div>`);
    expect(readJd(site, pickAdapter('https://internshala.com/job/x'))?.source).toBe('site');
    const ld = doc(`<script type="application/ld+json">${JSON.stringify({ '@type': 'JobPosting', description: `<p>${JD_BODY}</p><ul><li>Python</li></ul>` })}</script>`);
    expect(readJd(ld)).toMatchObject({ source: 'jsonld' });
    expect(readJd(ld)!.text).toContain('• Python');
    const page = doc(`<nav>Home Jobs</nav><section><h2>Job description</h2><p>${JD_BODY}</p></section><form><label>Name <input></label> responsibilities</form>`);
    const h = readJd(page)!;
    expect(h.source).toBe('heuristic');
    expect(h.text).toContain('Requirements: Python');
    expect(h.text).not.toContain('Home Jobs');
    expect(readJd(doc('<p>Short page with a form</p>'))).toBeUndefined();
  });

  const real = 'tests/fixtures/internshala/internshala-1.local.html';
  it.skipIf(!existsSync(real))('finds the JD on a real saved Internshala page', () => {
    const jd = readJd(doc(readFileSync(real, 'utf8')), pickAdapter('https://internshala.com/job/detail/x'));
    expect(jd?.text.length).toBeGreaterThan(300);
    expect(jd!.text).toMatch(/responsibilit|skill|about/i);
  });
});

describe('createJdReader', () => {
  const job = (role: string, body: string) => `<title>Jobs</title><h1>${role}</h1><section>${body} ${JD_BODY}</section>`;
  const setup = () => {
    let reads = 0;
    const read = createJdReader((d, a) => (reads++, readJd(d, a)));
    return { read, reads: () => reads };
  };
  const ashby = pickAdapter('https://jobs.ashbyhq.com/acme/1');

  it('Fill and Pin JD read it again even when nothing else on the page changed', () => {
    const { read, reads } = setup();
    const page = doc(job('Data Analyst', 'First job.'));
    read(page, 'https://x.example/jobs');
    page.querySelector('section')!.textContent = `Second job. ${JD_BODY}`;
    expect(read(page, 'https://x.example/jobs')!.text).toContain('First job.'); // saving metrics may use the last reading
    expect(read(page, 'https://x.example/jobs', undefined, true)!.text).toContain('Second job.');
    expect(read(page, 'https://x.example/jobs')!.text).toContain('Second job.');
    expect(reads()).toBe(2);
    page.querySelector('section')!.remove();
    expect(read(page, 'https://x.example/jobs', undefined, true)).toBeUndefined();
  });

  it('gives the new description when the job changes without a reload', () => {
    const { read, reads } = setup();
    const page = doc(job('Data Analyst', 'First job.'));
    expect(read(page, 'https://x.example/jobs/1')!.text).toContain('First job.');
    expect(read(page, 'https://x.example/jobs/1')!.text).toContain('First job.');
    expect(reads()).toBe(1); // still one scan per job
    page.querySelector('section')!.textContent = `Second job. ${JD_BODY}`;
    expect(read(page, 'https://x.example/jobs/2')!.text).toContain('Second job.');
    // Same address, another job.
    page.querySelector('h1')!.textContent = 'AI Engineer';
    page.querySelector('section')!.textContent = `Third job. ${JD_BODY}`;
    expect(read(page, 'https://x.example/jobs/2')!.text).toContain('Third job.');
  });

  it('never remembers a miss', () => {
    const { read } = setup();
    const page = doc('<h1>Jobs</h1><section>Loading…</section>');
    expect(read(page, 'https://x.example/1')).toBeUndefined();
    page.querySelector('section')!.textContent = `Loaded. ${JD_BODY}`;
    expect(read(page, 'https://x.example/1')!.text).toContain('Loaded.');
  });

  it('keeps the JD on the next step of the same job only', () => {
    const { read } = setup();
    const page = doc(`<title>AI Engineer @ Acme</title><section>${JD_BODY}</section>`);
    expect(read(page, 'https://jobs.ashbyhq.com/acme/1', ashby)).toBeDefined();
    page.querySelector('section')!.remove();
    expect(read(page, 'https://jobs.ashbyhq.com/acme/1/application', ashby)).toBeDefined();
    page.title = 'Designer @ Acme';
    expect(read(page, 'https://jobs.ashbyhq.com/acme/2/application', ashby)).toBeUndefined();
  });
});

describe('keyword matching', () => {
  it('synonyms, aliases, containment — without false matches', () => {
    expect(canonical('ML')).toBe(canonical('machine learning'));
    expect(canonical('Node.js')).toBe(canonical('NodeJS'));
    const terms = profileTerms(profile);
    expect(findTerm('ML', terms)?.term).toBe('Machine Learning');
    expect(findTerm('MySQL', terms)?.term).toBe('SQL');
    expect(findTerm('SQL databases', terms)?.term).toBe('SQL');
    expect(findTerm('Java', terms)).toBeUndefined(); // not JavaScript
    expect(findTerm('R&D', profileTerms({ ...profile, skills: [{ name: 'R', aliases: [], group: '', tracks: [] }] }))).toBeUndefined();
  });

  it('score = must-have ×2 + nice-to-have ×1 over the maximum; missing are skills to learn', () => {
    const m = matchKeywords({ mustHave: ['Python', 'ML', 'Tableau'], niceToHave: ['React', 'Kubernetes'], keywords: ['Dashboards'] }, profileTerms(profile));
    expect(m.matched).toEqual(['Python', 'ML', 'React']);
    expect(m.matchedAs).toEqual({ ML: 'Machine Learning' });
    expect(m.missing).toEqual(['Tableau', 'Kubernetes', 'Dashboards']);
    expect(m.score).toBe(Math.round(((2 + 2 + 1) / (6 + 2)) * 100));
  });

  it('only items tagged with the track (or untagged) count', () => {
    const jd = { mustHave: ['JavaScript', 'SQL'], niceToHave: [], keywords: [] };
    expect(matchKeywords(jd, profileTerms(profile, 'data_science')).matched).toEqual(['SQL']);
    expect(matchKeywords(jd, profileTerms(profile, 'ai_engineering')).matched).toEqual(['JavaScript']);
    expect(matchKeywords(jd, profileTerms(profile)).score).toBe(100);
  });

  it('guesses a track and writes a company-free summary', () => {
    expect(guessTrack({ role: 'Associate Product Manager', mustHave: [] })).toBe('product');
    expect(guessTrack({ role: 'Intern', mustHave: ['LLM', 'Python'] })).toBe('ai_engineering');
    const s = jdSummary({ company: 'Acme', role: 'Data Analyst', mustHave: ['SQL'], niceToHave: ['Python'], keywords: [], seniority: 'intern', location: 'Pune' });
    expect(s).toBe('Role: Data Analyst (intern). Requires: SQL. Nice to have: Python. Location: Pune.');
    expect(s).not.toContain('Acme');
  });
});

describe('extract_jd', () => {
  const input = { text: 'You will write SQL and run A/B tests. Dashboards in Tableau. Python is a plus.' };
  const out = (mustHave: string[]) => ({ company: null, role: null, mustHave, niceToHave: ['Python'], keywords: ['Dashboards'], seniority: null, location: null });
  it('accepts word forms of JD terms and drops invented ones', () => {
    expect(extractJdPrompt.validate!(input, out(['SQL', 'A/B testing', 'Tableau']))).toEqual([]);
    expect(extractJdPrompt.validate!(input, out(['SQL', 'Kubernetes']))[0]).toMatch(/Kubernetes/);
    expect(extractJdPrompt.salvage!(input, out(['SQL', 'Kubernetes'])).output.mustHave).toEqual(['SQL']);
  });

  it('never sends contact details from the JD', async () => {
    const reply = { content: [{ type: 'text' as const, text: JSON.stringify(out(['SQL'])) }], finishReason: { unified: 'stop' as const, raw: 'stop' }, usage: { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } }, warnings: [] };
    const model = new MockLanguageModelV4({ doGenerate: async () => reply });
    const res = await runTask(extractJdPrompt, { text: `${input.text} Mail hr@acme.example or call 9876543210, apply at https://acme.example/jobs` }, { settings: { ...DEFAULT_SETTINGS, provider: 'custom', model: 'm', apiKey: 'k' }, identity: base.identity, model });
    expect(res.ok).toBe(true);
    const sent = JSON.stringify(model.doGenerateCalls[0]!.prompt);
    expect(sent).not.toMatch(/hr@acme|9876543210|acme\.example\/jobs/);
  });
});

describe('pinned JD', () => {
  const now = 1_000_000_000;
  const extracted = { company: 'Acme', role: 'Data Analyst', mustHave: ['SQL'], niceToHave: [], keywords: [], seniority: null, location: null };
  const pin: PinnedJd = { id: 'current', text: 'Long JD text', url: 'https://jobs.example/apm', pinnedAt: now - 1000, extracted, track: 'data_science' };

  it('applies to a form without its own JD, or to the same job page, while fresh', () => {
    expect(pinApplies(pin, undefined, 'https://docs.google.com/forms/x', now)).toBe(pin);
    expect(pinApplies(pin, 'Other JD', 'https://other.example/job', now)).toBeUndefined();
    expect(pinApplies(pin, 'Same JD', 'https://jobs.example/apm?utm=1', now)).toBe(pin);
    expect(pinApplies(pin, undefined, 'https://x', now + PIN_FRESH_MS)).toBeUndefined();
    expect(jdForDrafts(pin, undefined, 'https://x', now)).toBe('Role: Data Analyst. Requires: SQL.');
    expect(jdForDrafts(undefined, 'P'.repeat(5000), 'https://x', now)).toHaveLength(1500);
    expect(draftContext(pin, undefined, 'https://x', now)).toEqual({ jdSummary: 'Role: Data Analyst. Requires: SQL.', track: 'data_science' });
    expect(draftContext(pin, 'Other JD', 'https://other.example/job', now)).toEqual({ jdSummary: 'Other JD' }); // not the pinned job's track
  });

  it('is not used once the same address shows another job', () => {
    const sales = 'Sell software to banks. Requirements: cold calling, negotiation, travel across Maharashtra, target ownership, client meetings. '.repeat(3);
    const data = 'Analyse product usage. Requirements: Python, dashboards, statistics, experiment design, clear writing for product teams. '.repeat(3);
    const p = { ...pin, text: data };
    expect(pinApplies(p, `${data} 120 applicants, posted 2 days ago`, pin.url, now)).toBe(p);
    expect(pinApplies(p, sales, pin.url, now)).toBeUndefined();
    expect(pinApplies({ ...p, source: 'pasted' }, sales, pin.url, now)).toBeDefined(); // the user chose that text
  });

  it('adds JD text, track and match score to a logged application, keeping edits', () => {
    const app = buildApplication(startSession(undefined, 'https://docs.google.com/forms/d/x/viewform', now - 5000), [], now, 'a');
    const withScore = withJd(app, undefined, pin, profile, now);
    expect(withScore).toMatchObject({ jdText: 'Long JD text', track: 'data_science', matchScore: 100 });
    expect(withJd({ ...app, track: 'product', matchScore: 10 }, undefined, pin, profile, now)).toMatchObject({ track: 'product', matchScore: 10 });
  });

  it('names the job from the pinned JD only when the form does not, and never mixes two companies', () => {
    const app = { ...buildApplication(startSession(undefined, 'https://careers.example.com/apply', now - 5000), [], now, 'a'), company: '', role: '' };
    const named = { ...pin, company: 'Cisco', role: 'ML Intern' };
    const names = (a: typeof app, pageJd?: string) => {
      const r = withJd(a, pageJd, named, profile, now);
      return [r.role, r.company];
    };
    expect(names(app)).toEqual(['ML Intern', 'Cisco']);
    expect(names({ ...app, company: 'cisco' })).toEqual(['ML Intern', 'cisco']);
    expect(names({ ...app, company: 'Acme' })).toEqual(['', 'Acme']);
    expect(names(app, 'The page has its own job description')).toEqual(['', '']);
  });
});

describe('resume import', () => {
  const resume = `Asha Example
asha.example@example.com | +91 98765 43210 | linkedin.com/in/asha-ex | github.com/ashaex
EXPERIENCE
Data Science Intern — Acme Analytics (Remote) Jan 2026 – Jun 2026
• Built a churn model in Python with 87% recall
SKILLS: Python, SQL, Tableau`;

  it('reads identity locally and redacts it before the AI call', () => {
    const id = parseIdentity(resume);
    expect(id).toMatchObject({ fullName: 'Asha Example', email: 'asha.example@example.com', phone: '9876543210', linkedin: 'https://linkedin.com/in/asha-ex', github: 'https://github.com/ashaex' });
    const ident = identityForRedaction(undefined, id);
    const sent = makeRedactor(ident).redact(resume);
    expect(() => assertNoPII(sent, ident)).not.toThrow();
    expect(sent).toContain('Acme Analytics');
  });

  const parsedOut: ParseResumeOutput = {
    education: [],
    experience: [
      { company: 'Acme Analytics', title: 'Data Science Intern', mode: 'remote', start: '2026-01', end: '2026-06', bullets: ['Built a churn model in Python with 87% recall', 'Led a team of 40 engineers'] },
      { company: 'Globex', title: 'CEO', mode: null, start: '2020-01', end: null, bullets: [] },
    ],
    projects: [],
    skills: ['Python', 'SQL', 'Tableau', 'Kubernetes'],
    certifications: [],
    languages: [],
  };

  it('keeps only what was copied from the resume', () => {
    const k = keepCopied(resume, parsedOut);
    expect(k.output.experience.map((e) => e.company)).toEqual(['Acme Analytics']);
    expect(k.output.experience[0]!.bullets).toEqual(['Built a churn model in Python with 87% recall']);
    expect(k.output.skills).toEqual(['Python', 'SQL', 'Tableau']);
    expect(k.dropped).toBe(3);
  });

  it('merges without changing what the profile already has', () => {
    const k = keepCopied(resume, parsedOut).output;
    const { items } = resumeItems(profile, parseIdentity(resume), k);
    const merged = addResumeItems(profile, items);
    expect(merged.identity.email).toBe(base.identity.email); // already set: kept
    expect(items.filter((i) => i.section === 'skills').map((i) => i.title)).toEqual(['Tableau']); // Python, SQL exist
    expect(merged.experience.find((e) => e.company === 'Acme Analytics')).toMatchObject({ start: '2026-01', end: '2026-06', mode: 'remote' });
    expect(resumeItems(merged, {}, k)).toEqual({ items: [], known: 4 });
  });
});
