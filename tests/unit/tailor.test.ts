// Week 8: the honesty check, choosing bullets, applying rewrites, building the resume, linking versions.
import 'fake-indexeddb/auto';
import { MockLanguageModelV4 } from 'ai/test';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { withJd } from '@/lib/jdUse';
import { runTask } from '@/lib/llm';
import { buildApplication, startSession } from '@/lib/metrics';
import { parseProfileJson } from '@/lib/profile';
import { rewriteBulletPrompt } from '@/lib/prompts';
import { DEFAULT_SETTINGS, pinnedJdSchema, tailoredResumeSchema } from '@/lib/schemas';
import { applicationFor, applyRewrites, buildResume, bulletsFor, chosenText, defaultEntries, keepChoices, planRewrites, resumeFileName, resumeText } from '@/lib/tailor';
import type { BulletReview, PinnedJd, Profile } from '@/lib/types';
import { canonical, draftProblems, matchKeywords, maxCharsFor, numbersIn, profileTerms, rewriteProblems } from '@/lib/validator';

const parsed = parseProfileJson(readFileSync('data/profile.example.json', 'utf8'));
if (!parsed.ok) throw new Error('profile');
const profile: Profile = parsed.profile;

const ORIGINAL = 'Built ML model in Python on 1,000 customer records, cutting churn by 20%';
const problems = (rewrite: string, over: Partial<Parameters<typeof rewriteProblems>[0]> = {}) =>
  rewriteProblems({ original: ORIGINAL, rewrite, facts: ['Job title: Data Intern'], profileSkills: ['Python', 'Machine Learning', 'ML', 'SQL', 'JavaScript'], forbidden: ['Snowplow', 'Acme'], maxChars: 200, ...over });

describe('numbersIn', () => {
  it('reads one number written in different ways as the same', () => {
    expect(numbersIn('1,000 = 1000 = 1k')).toEqual(['1000', '1000', '1000']);
    expect(numbersIn('10 lakh, 1000000, 1M, ₹10,00,000')).toEqual(['1000000', '1000000', '1000000', '1000000']);
    expect(numbersIn('20% 20 percent 20 per cent')).toEqual(['20%', '20%', '20%']);
    expect(numbersIn('three teams, 2x faster, 50+ users, 0.86 AUC')).toEqual(['2x', '50+', '0.86', '3']);
    expect(numbersIn('B2B on S3 with Python')).toEqual([]);
  });
});

describe('rewriteProblems (section 11.7)', () => {
  it('accepts honest rewording: synonyms, number formats, facts of the same item', () => {
    expect(problems('Built Machine Learning model in Python on 1k customer records, cutting churn by 20 percent')).toEqual([]);
    expect(problems('Developed Machine Learning (ML) models with Python, reducing customer churn 20%')).toEqual([]);
    expect(problems('Wrote JavaScript UI', { original: 'Wrote JS UI' })).toEqual([]);
    expect(problems('Built bot with LangChain', { original: 'Built bot', facts: ['Tech used: LangChain'] })).toEqual([]);
  });
  it.each([
    ['a tool outside the profile', 'Built ML model in Python and TensorFlow on 1,000 records', 'TensorFlow'],
    ['a lower-case tool', 'Built ML model in Python with kubernetes', 'not in your profile'],
    ['a profile skill this bullet does not show', 'Built ML model in Python and SQL', 'which this item does not mention'],
    ['a missing JD skill no list knows', 'Built ML model in Python with snowplow events', 'Snowplow'],
    ['the hiring company', 'Built ML model in Python for Acme', 'Acme'],
    ['an unknown employer', 'Built ML model in Python at Zentrix', 'Zentrix'],
    ['a well-known employer at the start', 'Google-scale ML model in Python', 'Google'],
    ['an unknown tool with odd casing', 'FlowForge ML model in Python', 'FlowForge'],
    ['a new number', 'Built ML model in Python, cutting churn by 35%', '35%'],
    ['a number that lost its meaning', 'Built 20 ML models in Python', 'number 20'],
    ['an inflated count', 'Built ML model in Python on 1,000+ records', '1000+'],
    ['a number in words', 'Built five ML models in Python', 'number 5'],
    ['a seniority claim', 'Led ML model work in Python', 'claim "led"'],
    ['a leftover placeholder', 'Built ML model in Python for {NAME}', 'placeholder'],
    ['nothing', '  ', 'empty'],
  ])('rejects %s', (_what, text, why) => {
    expect(problems(text).join('; ')).toContain(why);
  });
  it('ordinary words that are also tool names pass; "Java" is not JavaScript', () => {
    expect(problems('Built ML model in Python to react to churn, go live and excel')).toEqual([]);
    expect(problems('Wrote Java UI', { original: 'Wrote JavaScript UI' }).join()).toContain('Java');
  });
  it('enforces the length budget', () => {
    expect(maxCharsFor('x'.repeat(100))).toBe(110);
    expect(problems(`${ORIGINAL} for customers`, { maxChars: maxCharsFor(ORIGINAL) }).join()).toContain('limit');
  });
  it('the examples in the prompt follow its own rules', () => {
    const inputs = [...rewriteBulletPrompt.system.matchAll(/^- (\{.*\}) →\n(\{.*\})$/gm)];
    expect(inputs).toHaveLength(3);
    for (const [, i, o] of inputs) {
      const b = JSON.parse(i!) as { text: string; facts: string[]; keywords: string[]; maxChars: number };
      expect(b.maxChars).toBe(maxCharsFor(b.text));
      expect(rewriteProblems({ original: b.text, rewrite: (JSON.parse(o!) as { text: string }).text, facts: b.facts, profileSkills: b.keywords, forbidden: [], maxChars: b.maxChars })).toEqual([]);
    }
  });
});

const jd = { company: 'Acme', role: 'AI Intern', mustHave: ['ML', 'RAG', 'Kubernetes'], niceToHave: ['Python'], keywords: [], seniority: null, location: null };
const withRag: Profile = {
  ...profile,
  projects: [
    { ...profile.projects[0]!, tech: ['Python', 'LangChain', 'RAG'] },
    { id: 'p2', name: 'Site', tech: ['ML'], tracks: [], bullets: [{ id: 'p2-b1', text: `Machine Learning page by ${profile.identity.fullName}`, tracks: [] }, { id: 'p2-b2', text: 'TODO', tracks: [] }] },
  ],
  skills: [...profile.skills, { name: 'RAG', aliases: [], group: 'AI', tracks: [] }],
};
const track = 'ai_engineering';
const match = matchKeywords(jd, profileTerms(withRag, track));
const included = defaultEntries(withRag, track);
const plan = planRewrites(withRag, match, track, included, 'Acme');

describe('planRewrites', () => {
  it('sends only bullets that back a keyword up, with only their own keywords and facts', () => {
    const sent = plan.requests.flatMap((r) => r.bullets);
    expect(sent.map((b) => b.text)).toEqual([withRag.experience[0]!.bullets[0]!.text, withRag.projects[0]!.bullets[0]!.text]);
    // ML comes from the job title; Python is already in that bullet. RAG belongs to the project only.
    expect(sent.map((b) => b.keywords)).toEqual([['ML'], ['RAG', 'Python']]);
    const prompt = rewriteBulletPrompt.buildPrompt(plan.requests[0]!);
    expect(prompt).not.toMatch(/Kubernetes|Example Analytics|Acme/);
  });
  it('keeps a bullet with personal details at home and skips TODO bullets', () => {
    expect(plan.reviews.find((r) => r.id === 'p2-b1')!.note).toMatch(/personal details/);
    expect(plan.reviews.some((r) => r.id === 'p2-b2')).toBe(false);
  });
  it('uses the track, with a fallback when every bullet is tagged for another one', () => {
    expect(defaultEntries(profile, 'product')).toEqual([]);
    expect(bulletsFor(profile.projects[0]!, 'product')).toHaveLength(1);
  });
});

describe('applying rewrites', () => {
  const answer = (text: string) => [{ ok: true as const, output: { rewrites: [{ id: 'b2', text, usedKeywords: [] }] } }];
  const row = (rs: BulletReview[]) => rs.find((r) => r.id === 'proj-1-b1')!;
  it('an honest rewrite is only a proposal; a dishonest one is refused with the reason', () => {
    const good = row(applyRewrites(plan, answer('Built a RAG Q&A bot in Python over 200 PDF manuals using LangChain and FAISS')));
    expect(good).toMatchObject({ choice: 'original', proposed: expect.stringContaining('RAG') as string });
    expect(good.requestId).toBeUndefined();
    const bad = row(applyRewrites(plan, answer('Built a RAG bot on Kubernetes over 200 PDF manuals')));
    expect(bad.proposed).toBeUndefined();
    expect(bad.rejected!.problems.join()).toContain('Kubernetes');
  });
  it('a failed request keeps the originals and says why', () => {
    expect(row(applyRewrites(plan, [{ ok: false, error: 'Groq is busy.' }])).note).toContain('Groq is busy.');
  });
  it('runTask retries a dishonest answer with the reason, and still returns it for the review if it stays', async () => {
    const prompts: string[] = [];
    const model = new MockLanguageModelV4({
      doGenerate: async (o) => {
        prompts.push(JSON.stringify(o.prompt));
        return {
          content: [{ type: 'text', text: JSON.stringify({ rewrites: [{ id: 'b2', text: 'Built a RAG bot on Kubernetes', usedKeywords: ['RAG'] }] }) }],
          finishReason: { unified: 'stop', raw: 'stop' },
          usage: { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } },
          warnings: [],
        };
      },
    });
    const res = await runTask(rewriteBulletPrompt, plan.requests[0]!, { settings: { ...DEFAULT_SETTINGS, apiKey: 'k', model: 'm' }, identity: withRag.identity, model });
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain('Kubernetes');
    expect(res.ok).toBe(true);
    if (res.ok) expect(row(applyRewrites(plan, [res])).rejected).toBeDefined();
  });
  it('the user’s choices survive tailoring again; a bullet changed in the profile wins over an old review', () => {
    const first = applyRewrites(plan, answer('Built a RAG Q&A bot over 200 PDF manuals using LangChain and FAISS'));
    const accepted = first.map((r) => (r.proposed ? { ...r, choice: 'proposed' as const } : r));
    const again = row(keepChoices(applyRewrites(plan, [{ ok: false, error: 'x' }]), accepted));
    expect(again.choice).toBe('proposed');
    expect(chosenText(again, again.original)).toBe(again.proposed);
    expect(chosenText(again, 'New text')).toBe('New text');
    expect(chosenText({ ...again, choice: 'original' }, again.original)).toBe(again.original);
  });
});

describe('buildResume', () => {
  const bullets = applyRewrites(plan, []);
  const resume = buildResume(withRag, { company: 'Acme', role: 'AI Intern', url: 'u', text: 'jd' }, match, { track, included, bullets });
  it('has no identity and no missing skill, and puts matched skills first', () => {
    expect(tailoredResumeSchema.safeParse(resume).success).toBe(true);
    const { jdText: _jd, ...job } = resume.job;
    const text = JSON.stringify({ ...resume, job });
    for (const v of [profile.identity.email, profile.identity.phone, 'Kubernetes', 'TODO']) expect(text).not.toContain(v);
    expect(resume.skills.find((s) => s.group === 'AI')!.names).toEqual(['Machine Learning', 'RAG']);
    expect(resume.education[0]).toEqual({ title: 'B.Tech, Computer Engineering', place: 'Example Institute of Technology, Pune', dates: '2021 – 2025', score: 'CGPA 8.1/10' });
    expect(resumeText(resume)).toContain('EXPERIENCE\nMachine Learning Intern, Example Analytics (Jun 2024 – Dec 2024)');
  });
  it('leaves out entries the user unticked', () => {
    expect(buildResume(withRag, { url: '', text: '' }, match, { track, included: [], bullets }).projects).toEqual([]);
  });
  it('names the file safely', () => {
    expect(resumeFileName('Asha Example', { company: 'A/B & Co.', role: 'AI Intern' })).toBe('Asha-Example-A-B-Co-AI-Intern.pdf');
    expect(resumeFileName('TODO', { company: '', role: '' })).toBe('Resume.pdf');
  });
});

describe('linking a version to its application', () => {
  const now = 1_000_000;
  const pin: PinnedJd = { id: 'current', text: 'JD', url: 'https://a.example/job', company: 'Acme', role: 'AI Intern', pinnedAt: now - 1000, resumeVersionId: 'v1' };
  const app = (url: string, over = {}) => ({ ...buildApplication(startSession(undefined, url, now - 500), [], now, 'app'), ...over });
  it('an application logged after the export gets the version, never replacing another', () => {
    expect(pinnedJdSchema.safeParse(pin).success).toBe(true);
    expect(withJd(app('https://forms.example/x'), undefined, pin, undefined, now).resumeVersionId).toBe('v1');
    expect(withJd(app('https://forms.example/x', { resumeVersionId: 'v0' }), undefined, pin, undefined, now).resumeVersionId).toBe('v0');
    // A page with its own, different JD is another job.
    expect(withJd(app('https://other.example/x'), 'Another JD', pin, undefined, now).resumeVersionId).toBeUndefined();
  });
  it('finds an application already logged for this job', () => {
    expect(applicationFor([app('https://a.example/job')], pin)?.id).toBe('app');
    expect(applicationFor([app('https://f.example', { company: 'ACME', role: 'ai intern' })], pin)?.id).toBe('app');
    expect(applicationFor([app('https://f.example')], pin)).toBeUndefined();
    expect(applicationFor([app('https://a.example/job', { resumeVersionId: 'v0' })], pin)).toBeUndefined();
  });
});

describe('rewrite_bullet retry feedback', () => {
  it('quotes the refused text with the reason', () => {
    const input = { bullets: [{ id: 'b1', text: 'Cut costs', keywords: [], facts: [], maxChars: 9 }], check: () => ['12 characters, the limit is 9'] };
    const out = { rewrites: [{ id: 'b1', text: 'Reduced cost', usedKeywords: [] }] };
    expect(rewriteBulletPrompt.validate!(input, out)).toEqual([
      'b1 ("Reduced cost"): 12 characters, the limit is 9',
      'b1: remove at least 6 characters: drop words, or keep only one keyword',
    ]);
  });
});

describe('draftProblems: drafts are held to the facts and the question', () => {
  const check = (text: string, over: Partial<Parameters<typeof draftProblems>[0]> = {}) =>
    draftProblems({ text, question: 'Why do you want to join us?', facts: ['Skills: Python, SQL', 'Built a churn model in Python on 50k records', 'Led a team of 3'], backed: ['Python', 'SQL', 'LangChain'], ...over });

  it('accepts honest prose, in other tenses and number formats', () => {
    expect(check('I want to join {COMPANY} as {ROLE}. Leading a team of three, I built a churn model in Python on 50,000 records, which led to a clearer picture of who leaves.')).toEqual([]);
  });

  it('refuses skills, numbers, claims and employers nobody stated', () => {
    expect(check('I use Kubernetes daily.')).toEqual(['it names "Kubernetes", which is not in your profile']);
    expect(check('I use LangChain daily.')).toEqual(['it names "LangChain", which is not in the facts used for this question']);
    expect(check('My model cut churn by 20%.')[0]).toMatch(/20%/);
    expect(check('I am an expert in SQL.')[0]).toMatch(/expert/);
    expect(check('At Google I built a model in Python.')[0]).toMatch(/Google/);
  });

  it('the question may name a skill or a number; the job text may not', () => {
    expect(check('I have not used Kubernetes yet, but I would like to.', { question: 'Have you used Kubernetes?' })).toEqual([]);
    expect(check('I know Kubernetes well.', { jdSummary: 'Requires: Kubernetes.' })).toHaveLength(1);
    expect(check('I would like to work at Google.', { jdSummary: 'Google is hiring a data intern.' })).toEqual([]);
  });
});

describe('the honesty check tells related claims apart', () => {
  const bullet = (original: string, rewrite: string) => rewriteProblems({ original, rewrite, facts: [], profileSkills: [], forbidden: [], maxChars: 200 });
  const jdWants = (k: string) => ({ mustHave: [k], niceToHave: [], keywords: [] });
  const has = (said: string) => [{ term: said, said, key: canonical(said) }];

  it.each([
    ['version control', 'GitHub'],
    ['CI', 'CI/CD'],
    ['experimentation', 'A/B testing'],
    ['APIs', 'REST APIs'],
  ])('%s does not back up %s, although they match for the score', (a, b) => {
    expect(bullet(`Used ${a} at work`, `Used ${b} at work`).join()).toContain(b);
    expect(draftProblems({ text: `I used ${b} at work.`, question: 'What do you know?', facts: [`Used ${a} at work`] }).join()).toContain(b);
    expect(matchKeywords(jdWants(b), has(a)).score).toBe(100);
    expect(matchKeywords(jdWants(a), has(b)).score).toBe(100);
  });
  it.each([
    ['GitHub', 'version control'],
    ['A/B testing', 'experimentation'],
  ])('%s does not become %s either', (a, b) => {
    expect(bullet(`Used ${a} at work`, `Used ${b} at work`)).not.toEqual([]);
  });
  it('real synonyms still pass', () => {
    expect(bullet('Used continuous integration', 'Used CI')).toEqual([]);
    expect(bullet('Ran A/B tests', 'Ran split testing')).toEqual([]);
    expect(bullet('Wrote RESTful APIs', 'Wrote REST APIs')).toEqual([]);
  });
  it('a keyword is offered for a bullet only when the bullet claims it', () => {
    const p: Profile = { ...profile, projects: [], skills: [], experience: [{ ...profile.experience[0]!, title: 'Intern', bullets: [{ id: 'v', text: 'Kept reports under version control', tracks: [] }] }] };
    const m = matchKeywords(jdWants('GitHub'), profileTerms(p));
    expect(m.matched).toEqual(['GitHub']);
    expect(planRewrites(p, m, undefined, defaultEntries(p)).requests).toEqual([]);
  });

  it.each([
    ['Assisted with a churn dashboard', 'Built a churn dashboard', 'built'],
    ['Helped build a churn dashboard', 'Built a churn dashboard', 'built'],
    ['Helped design the sign-up flow', 'Designed the sign-up flow', 'designed'],
    ['Supported the platform team', 'Architected the platform', 'architected'],
    ['Helped raise sign-ups', 'Drove sign-ups', 'drove'],
    ['Assisted the team that built the site', 'Built the site', 'built'],
    ['Helped build a dashboard', 'Built a dashboard that helped sales', 'built'],
  ])('"%s" may not become "%s"', (original, rewrite, verb) => {
    expect(bullet(original, rewrite).join()).toContain(`says "${verb}"`);
  });
  it('help that stays help, and work the bullet itself claims, pass', () => {
    expect(bullet('Helped build a churn dashboard', 'Assisted in building a churn dashboard')).toEqual([]);
    expect(bullet('Supported 40 users and built a dashboard', 'Supported 40 users and built one dashboard')).toEqual([]);
    expect(bullet('Made a churn dashboard', 'Built a churn dashboard')).toEqual([]);
  });
  it('a draft may not take credit either, unless another fact gives it', () => {
    const draft = (facts: string[]) => draftProblems({ text: 'I built a churn dashboard.', question: 'Tell us about your work', facts });
    expect(draft(['Assisted with a churn dashboard']).join()).toMatch(/"built".*assisted/);
    expect(draft(['Helped build a churn dashboard'])).toHaveLength(1);
    expect(draft(['Assisted the sales team', 'Built a churn dashboard'])).toEqual([]);
    expect(draft(['Made a churn dashboard'])).toEqual([]);
  });
});

describe('skills your bullets describe', () => {
  // The example profile has a "retrieval-augmented Q&A bot" bullet and no RAG skill.
  const jd = { mustHave: ['RAG', 'RAG pipelines', 'Python'], niceToHave: [], keywords: [] };

  it('count towards the score instead of being "skills to learn"', () => {
    const m = matchKeywords(jd, profileTerms(profile));
    expect(m).toMatchObject({ missing: [], score: 100 });
    expect(m.matchedAs.RAG).toBe('Retrieval-Augmented Generation');
  });

  it('only for the track of the bullet, and only what is named', () => {
    expect(matchKeywords(jd, profileTerms(profile, 'product')).missing).toContain('RAG');
    expect(matchKeywords({ mustHave: ['GitHub Actions', 'Kubernetes'], niceToHave: [], keywords: [] }, [...profileTerms(profile), { term: 'Git', said: 'Git', key: canonical('Git') }]).matched).toEqual([]);
  });

  it('may be named in the reworded bullet that describes them, and in no other', () => {
    const base = { facts: [], profileSkills: ['RAG'], forbidden: [], maxChars: 200 };
    expect(rewriteProblems({ ...base, original: 'Built a retrieval-augmented bot', rewrite: 'Built a RAG bot' })).toEqual([]);
    expect(rewriteProblems({ ...base, original: 'Built a chat bot', rewrite: 'Built a RAG bot' })).not.toEqual([]);
  });
});
