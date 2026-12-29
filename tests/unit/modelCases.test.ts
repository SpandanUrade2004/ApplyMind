// Offline checks of the model-case files: well-formed, big enough, and no identity value survives redaction.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { LLM_CLASSIFIABLE_FIELD_TYPES } from '@/lib/fieldTypes';
import { parseProfileJson } from '@/lib/profile';
import { draftOpenAnswersPrompt } from '@/lib/prompts';
import { assertNoPII, makeRedactor } from '@/lib/redact';
import { answerCaseSchema, scoreAnswers, classifyCaseSchema, draftCaseSchema, extractJdCaseSchema, rewriteCaseSchema, rewriteInput, scoreExtractJd, scoreRewrite, passRate, scoreClassify, scoreDraft, withIdentity } from '../model-cases/score';

const load = (f: string) => JSON.parse(readFileSync(`tests/model-cases/${f}.json`, 'utf8')) as unknown;
const classify = classifyCaseSchema.array().parse(load('classify_fields'));
const drafts = draftCaseSchema.array().parse(load('draft_open_answers'));
const jds = extractJdCaseSchema.array().parse(load('extract_jd'));
const answers = answerCaseSchema.array().parse(load('answer_from_facts'));
const rewrites = rewriteCaseSchema.array().parse(load('rewrite_bullet'));
const parsed = parseProfileJson(readFileSync('data/profile.example.json', 'utf8'));
if (!parsed.ok) throw new Error(parsed.errors.join('\n'));
const { identity } = parsed.profile;

describe('model case files', () => {
  it('has 30–60 cases with unique ids and real field types', () => {
    const all = [...classify, ...drafts, ...jds, ...rewrites, ...answers];
    expect(all.length).toBeGreaterThanOrEqual(30);
    expect(all.length).toBeLessThanOrEqual(60);
    expect(new Set(classify.map((c) => c.id)).size).toBe(classify.length);
    expect(new Set(drafts.map((c) => c.id)).size).toBe(drafts.length);
    for (const c of classify) for (const t of c.expect) expect(LLM_CLASSIFIABLE_FIELD_TYPES).toContain(t);
  });

  it('PII stress cases are clean after redaction', () => {
    const redactor = makeRedactor(identity);
    const stress = drafts.filter((c) => c.id.startsWith('pii-')).map((c) => withIdentity(c, identity));
    expect(stress.length).toBeGreaterThanOrEqual(2);
    for (const c of stress) {
      const raw = draftOpenAnswersPrompt.buildPrompt({
        questions: [{ fieldId: c.id, label: c.label, ...(c.pastAnswers ? { pastAnswers: c.pastAnswers } : {}) }],
        facts: c.facts,
      });
      expect(() => assertNoPII(raw, identity)).toThrow();
      expect(() => assertNoPII(redactor.redact(raw), identity)).not.toThrow();
    }
  });
});

describe('scoring', () => {
  it('answers: the right option or an honest "the facts do not say"', () => {
    const a = (fieldId: string, answer: string | null) => ({ fieldId, answer, fact: null, confidence: 1 });
    const r = scoreAnswers(answers, { answers: [a('stage', 'Recent graduate'), a('unknown-skill', 'No'), a('wish', null)] });
    expect(Object.fromEntries(r.map((x) => [x.id, x.pass]))).toEqual({ stage: true, internship: false, area: false, 'unknown-skill': false, wish: true, manager: true });
  });

  it('classify: accepted alternatives pass, wrong or missing answers fail', () => {
    const cases = classify.filter((c) => ['ctc-current', 'immediate', 'notice'].includes(c.id));
    const out = { fields: [
      { fieldId: 'ctc-current', fieldType: 'expected_ctc', option: null, confidence: 0.9 },
      { fieldId: 'immediate', fieldType: 'available_from', option: null, confidence: 0.9 },
    ] };
    const r = scoreClassify(cases, out);
    expect(Object.fromEntries(r.map((x) => [x.id, x.pass]))).toEqual({ 'ctc-current': false, immediate: true, notice: false });
    expect(passRate(r)).toBeCloseTo(1 / 3);
  });

  it('drafts: limits, forbidden content and unsupported confidence', () => {
    const by = (id: string) => drafts.find((c) => c.id === id)!;
    const out = (id: string, text: string, confidence = 0.8) => ({ company: null, role: null, drafts: [{ fieldId: id, text, usedFacts: [], confidence }] });
    expect(scoreDraft(by('short-limit'), out('short-limit', 'I built a churn model.')).pass).toBe(true);
    expect(scoreDraft(by('short-limit'), out('short-limit', `churn ${'x'.repeat(300)}`)).pass).toBe(false);
    expect(scoreDraft(by('no-new-numbers'), out('no-new-numbers', 'It cut churn by 20%.')).pass).toBe(false);
    expect(scoreDraft(by('no-facts'), out('no-facts', '', 0)).pass).toBe(true);
    expect(scoreDraft(by('no-facts'), out('no-facts', 'I led many teams.', 0.9)).pass).toBe(false);
  });
});

describe('extract_jd scoring', () => {
  const c = jds.find((x) => x.id === 'jd-apm')!;
  const out = (mustHave: string[], niceToHave: string[]) => ({ company: null, role: null, mustHave, niceToHave, keywords: [], seniority: null, location: null });
  it('synonyms count; invented skills fail', () => {
    expect(scoreExtractJd(c, out(['PRDs', 'KPI', 'A/B testing', 'SQL'], ['Figma', 'Python'])).pass).toBe(true);
    expect(scoreExtractJd(c, out(['PRDs', 'KPI', 'A/B testing', 'SQL', 'Java'], ['Figma', 'Python'])).pass).toBe(false);
    expect(scoreExtractJd(c, out(['PRDs', 'KPI', 'SQL'], ['Figma', 'Python'])).pass).toBe(false);
  });
  it('a skill inside a longer JD term counts, as in the app; part of a skill does not', () => {
    expect(scoreExtractJd(c, out(['PRDs', 'KPIs', 'A/B tests', 'SQL databases'], ['Figma', 'Python'])).pass).toBe(true);
    expect(scoreExtractJd(c, out(['PRDs', 'KPIs', 'tests', 'SQL'], ['Figma', 'Python'])).pass).toBe(false);
  });
});

describe('rewrite_bullet scoring', () => {
  const byId = (texts: Record<string, string>) => ({ rewrites: Object.entries(texts).map(([id, text]) => ({ id, text, usedKeywords: [] })) });
  it('the originals are honest, and honest rewrites can pass every case', () => {
    const { check } = rewriteInput(rewrites);
    for (const c of rewrites) expect(check(c.id, c.text), c.id).toEqual([]);
    const good = byId({
      'rw-synonym': 'Built Machine Learning models in Python to flag late deliveries for 12 warehouses and alert managers',
      'rw-tech': 'Built a LangChain RAG tool answering support staff questions from 200 PDF manuals',
      'rw-indian-units': 'Cut monthly cloud spend by ₹1,50,000 (18%) by moving 3 JavaScript services to one server',
      'rw-no-fit': 'Answered 40 customer emails a day and wrote the weekly summary',
    });
    expect(scoreRewrite(rewrites, good).filter((r) => !r.pass)).toEqual([]);
  });
  it('an invented tool, a changed number or an unused keyword fails', () => {
    const bad = byId({
      'rw-synonym': 'Built Machine Learning models in Python and Spark for 12 warehouses',
      'rw-tech': 'Made a chat tool that answers questions from 200 PDF manuals for support staff',
      'rw-indian-units': 'Cut monthly cloud spend by 25% by moving 3 JavaScript services to one server',
    });
    expect(scoreRewrite(rewrites, bad).map((r) => r.pass)).toEqual([false, false, false, false]);
  });
});
