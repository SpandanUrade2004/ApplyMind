// Runs the model cases against a live provider. Started by `pnpm test:models --provider <id> --model <id>`
// (scripts/test-models.mjs), with the key in TEST_API_KEY. Uses only the fake example profile.
import 'fake-indexeddb/auto';
import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { KEY_OPTIONAL_PROVIDERS, type ProviderId } from '@/lib/constants';
import { db } from '@/lib/db';
import { LLM_CLASSIFIABLE_FIELD_TYPES } from '@/lib/fieldTypes';
import { isConfigured, runTask, testConnection, type TaskResult } from '@/lib/llm';
import { parseProfileJson } from '@/lib/profile';
import { answerFromFactsPrompt, classifyFieldsPrompt, draftOpenAnswersPrompt, extractJdPrompt, rewriteBulletPrompt } from '@/lib/prompts';
import { assertNoPII } from '@/lib/redact';
import { settingsSchema } from '@/lib/schemas';
import { ANSWER_BACKED, ANSWER_FACTS, answerCaseSchema, scoreAnswers, classifyCaseSchema, draftCaseSchema, extractJdCaseSchema, rewriteCaseSchema, rewriteInput, scoreExtractJd, scoreRewrite, PASS_RATE, passRate, scoreClassify, scoreDraft, withIdentity, type CaseResult } from './score';

const load = (f: string) => JSON.parse(readFileSync(`tests/model-cases/${f}.json`, 'utf8')) as unknown;
const env = process.env;
const BATCH = 10;
/** Gitignored (*.local.*). Holds scores and failure reasons, never the key. */
const REPORT = 'tests/model-cases/results.local.txt';
function report(text: string): void {
  writeFileSync(REPORT, `${new Date().toISOString()}\n${text}\n`);
  console.log(`\n${text}\n(also saved to ${REPORT})\n`);
}
const PAUSE_MS = Number(env.TEST_PAUSE_MS ?? 4000); // free tiers allow only a few requests a minute
/** Free tiers pause a key for about a minute after a burst: wait it out instead of failing the cases. */
const BUSY_WAIT_MS = Number(env.TEST_BUSY_WAIT_MS ?? 65_000);
const BUSY_TRIES = 6;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function patiently<T extends { ok: boolean }>(what: string, call: () => Promise<T>, isBusy: (r: T) => boolean): Promise<T> {
  for (let i = 1; ; i++) {
    const res = await call();
    if (!isBusy(res) || i === BUSY_TRIES) return res;
    process.stderr.write(`  ${what}: provider limit reached, waiting ${Math.round(BUSY_WAIT_MS / 1000)} s (${i}/${BUSY_TRIES - 1})…\n`);
    await sleep(BUSY_WAIT_MS);
  }
}

async function run<O>(what: string, call: () => Promise<TaskResult<O>>): Promise<TaskResult<O>> {
  const res = await patiently(what, call, (r) => !r.ok && r.reason === 'busy');
  process.stderr.write(`  ${what}: ${res.ok ? 'answered' : 'failed'}\n`);
  await sleep(PAUSE_MS);
  return res;
}

describe('model cases (live provider)', () => {
  it('passes at least 90%', { timeout: 60 * 60_000 }, async () => {
    const settings = settingsSchema.parse({
      provider: env.TEST_PROVIDER as ProviderId,
      model: env.TEST_MODEL ?? '',
      apiKey: env.TEST_API_KEY ?? '',
      ...(env.TEST_BASE_URL ? { customBaseUrl: env.TEST_BASE_URL } : {}),
    });
    if (!isConfigured(settings)) {
      throw new Error(KEY_OPTIONAL_PROVIDERS.has(settings.provider) ? 'Pass --model.' : 'Pass --model and set TEST_API_KEY.');
    }
    const parsed = parseProfileJson(readFileSync('data/profile.example.json', 'utf8'));
    if (!parsed.ok) throw new Error(parsed.errors.join('\n'));
    const { identity } = parsed.profile;
    const ctx = { settings, identity };

    // A wrong key, model id or stopped server would fail every case the same way: say so once instead.
    const hello = await patiently('connection check', () => testConnection(settings), (h) => !h.ok && / is busy right now/.test(h.error));
    if (!hello.ok) {
      const raw = (await db.requestLog.toArray()).at(-1)?.error ?? '';
      report(`NOT RUN — ${settings.provider} · ${settings.model}\n${hello.error}\n${raw}`);
      throw new Error(`Cases not run: ${hello.error}`);
    }

    const classifyResults: CaseResult[] = [];
    const cases = classifyCaseSchema.array().parse(load('classify_fields'));
    for (let i = 0; i < cases.length; i += BATCH) {
      const batch = cases.slice(i, i + BATCH);
      const fields = batch.map(({ id, label, kind, helperText, options }) => ({
        fieldId: id, label, kind, ...(helperText ? { helperText } : {}), ...(options ? { options } : {}),
      }));
      const res = await run(`classify ${i + 1}–${i + batch.length} of ${cases.length}`, () => runTask(classifyFieldsPrompt, { fields, allowedTypes: LLM_CLASSIFIABLE_FIELD_TYPES }, ctx));
      classifyResults.push(...(res.ok ? scoreClassify(batch, res.output) : batch.map((c) => ({ id: c.id, pass: false, why: res.error }))));
    }

    const answerCases = answerCaseSchema.array().parse(load('answer_from_facts'));
    const ans = await run('answer_from_facts', () =>
      runTask(answerFromFactsPrompt, { questions: answerCases.map(({ id, label, options }) => ({ fieldId: id, label, options })), facts: ANSWER_FACTS, backed: ANSWER_BACKED }, ctx));
    const answerResults: CaseResult[] = ans.ok ? scoreAnswers(answerCases, ans.output) : answerCases.map((c) => ({ id: c.id, pass: false, why: ans.error }));

    const draftResults: CaseResult[] = [];
    // Like the app: one request per open question.
    const draftCases = draftCaseSchema.array().parse(load('draft_open_answers')).map((c) => withIdentity(c, identity));
    for (const [i, c] of draftCases.entries()) {
      const questions = [{
        fieldId: c.id, label: c.label, ...(c.maxLength ? { maxLength: c.maxLength } : {}), ...(c.pastAnswers ? { pastAnswers: c.pastAnswers } : {}),
      }];
      const res = await run(`draft ${i + 1} of ${draftCases.length}`, () =>
        runTask(draftOpenAnswersPrompt, { questions, facts: c.facts, ...(c.jdSummary ? { jdSummary: c.jdSummary } : {}) }, ctx));
      draftResults.push(res.ok ? scoreDraft(c, res.output) : { id: c.id, pass: false, why: res.error });
    }

    const jdResults: CaseResult[] = [];
    for (const c of extractJdCaseSchema.array().parse(load('extract_jd'))) {
      const res = await run(`extract_jd ${c.id}`, () => runTask(extractJdPrompt, { text: c.text }, ctx));
      jdResults.push(res.ok ? scoreExtractJd(c, res.output) : { id: c.id, pass: false, why: res.error });
    }

    const rewriteCases = rewriteCaseSchema.array().parse(load('rewrite_bullet'));
    const rw = await run('rewrite_bullet', () => runTask(rewriteBulletPrompt, rewriteInput(rewriteCases), ctx));
    const rewriteResults: CaseResult[] = rw.ok ? scoreRewrite(rewriteCases, rw.output) : rewriteCases.map((c) => ({ id: c.id, pass: false, why: rw.error }));

    const logs = await db.requestLog.toArray();
    const all = [...classifyResults, ...answerResults, ...draftResults, ...jdResults, ...rewriteResults];
    const line = (name: string, r: CaseResult[]) => `${name.padEnd(20)} ${r.filter((x) => x.pass).length}/${r.length}  ${(passRate(r) * 100).toFixed(0)}%`;
    report(
      [
        `Model cases — ${settings.provider} · ${settings.model}`,
        line('classify_fields', classifyResults),
        line('answer_from_facts', answerResults),
        line('draft_open_answers', draftResults),
        line('extract_jd', jdResults),
        line('rewrite_bullet', rewriteResults),
        line('TOTAL', all),
        ...all.filter((r) => !r.pass).map((r) => `  ✗ ${r.id}: ${r.why}`),
      ].join('\n'),
    );
    // A leak fails the run whatever the pass rate.
    for (const l of logs) expect(() => assertNoPII(l.promptText, identity)).not.toThrow();
    const rate = passRate(all);
    expect(rate, `Passed ${(rate * 100).toFixed(0)}% — the suite needs at least ${PASS_RATE * 100}%`).toBeGreaterThanOrEqual(PASS_RATE);
  });
});
