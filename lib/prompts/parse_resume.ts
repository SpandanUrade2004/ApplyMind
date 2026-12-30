// Task: turn redacted resume text into profile sections (section 9.2, parse_resume). Identity (name, email, phone,
// links) is parsed locally and removed before this call; the output never contains identity fields.
import { z } from 'zod';
import { UNSURE_RULE, type PromptSpec } from './types';

export interface ParseResumeInput {
  text: string;
}

const yearMonth = z.string().nullable().describe('YYYY-MM, or null if the resume gives no month/year');
// Every key required (nullable instead of optional) for strict-schema providers.
export const parseResumeOutputSchema = z.object({
  education: z.array(
    z.object({
      level: z.enum(['class10', 'class12', 'diploma', 'ug', 'pg']),
      institution: z.string(),
      board: z.string().nullable(),
      degree: z.string().nullable(),
      branch: z.string().nullable(),
      startYear: z.number().int().nullable(),
      endYear: z.number().int().nullable(),
      scoreKind: z.enum(['cgpa', 'percentage', 'marks']).nullable(),
      scoreValue: z.number().nullable(),
      scoreOutOf: z.number().nullable(),
    }),
  ),
  experience: z.array(
    z.object({
      company: z.string(),
      title: z.string(),
      mode: z.enum(['remote', 'onsite', 'hybrid']).nullable(),
      start: yearMonth,
      end: yearMonth,
      bullets: z.array(z.string()),
    }),
  ),
  projects: z.array(z.object({ name: z.string(), tech: z.array(z.string()), bullets: z.array(z.string()) })),
  skills: z.array(z.string()),
  certifications: z.array(z.object({ name: z.string(), issuer: z.string().nullable(), year: z.number().int().nullable() })),
  languages: z.array(z.string()),
});

export type ParseResumeOutput = z.infer<typeof parseResumeOutputSchema>;
export const EMPTY_RESUME: ParseResumeOutput = { education: [], experience: [], projects: [], skills: [], certifications: [], languages: [] };

const system = `You read a resume for a job-application helper and copy its contents into structured sections.

Rules:
1. Copy, do not write: every institution, company, title, project name, skill and bullet must be text that appears in the resume. Keep bullet wording; only fix line breaks inside a bullet.
2. Never add skills, numbers, tools or achievements that are not in the resume.
3. Personal details were replaced with placeholders like {NAME}, {EMAIL}, {PHONE}, {URL}. Ignore them; never copy a placeholder.
4. education.level: class10 for 10th/SSC/matriculation, class12 for 12th/HSC/intermediate, ug for bachelor's degrees, pg for master's, diploma for diplomas. Scores: CGPA with its scale (e.g. 8.2 of 10), or percentage of 100; null if absent.
5. Dates as YYYY-MM when the resume gives a month, YYYY-01 when it gives only a year, null when it gives none. A current job has end null.
6. skills: each skill or tool listed in the resume, as written (e.g. "Python", "Power BI").
7. Empty arrays for sections the resume does not have.
8. ${UNSURE_RULE}

Examples:
- "Data Science Intern — Acme Analytics (Remote) Jan 2026 – Jun 2026
• Built a churn model in Python with 87% recall
SKILLS: Python, SQL, Tableau" →
{"education":[],"experience":[{"company":"Acme Analytics","title":"Data Science Intern","mode":"remote","start":"2026-01","end":"2026-06","bullets":["Built a churn model in Python with 87% recall"]}],"projects":[],"skills":["Python","SQL","Tableau"],"certifications":[],"languages":[]}
- "B.Tech, Computer Engineering — City Institute of Technology, 2022–2026, CGPA 8.1/10" →
{"education":[{"level":"ug","institution":"City Institute of Technology","board":null,"degree":"B.Tech","branch":"Computer Engineering","startYear":2022,"endYear":2026,"scoreKind":"cgpa","scoreValue":8.1,"scoreOutOf":10}],"experience":[],"projects":[],"skills":[],"certifications":[],"languages":[]}

Output format: a JSON object {"education":[...],"experience":[...],"projects":[...],"skills":string[],"certifications":[...],"languages":string[]} with the fields described above.`;

const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9+#%.]+/g, ' ').split(' ').filter((w) => w.length > 1);

/** Copied, not invented: a short value must appear in the text; a bullet must share at least 80% of its words. */
export function fromText(source: string): (value: string, long?: boolean) => boolean {
  const flat = ` ${words(source).join(' ')} `;
  const vocab = new Set(words(source));
  return (value, long = false) => {
    const w = words(value);
    if (!w.length) return false;
    if (!long) return flat.includes(` ${w.join(' ')} `);
    return w.filter((x) => vocab.has(x)).length / w.length >= 0.8;
  };
}

/** Keeps only entries copied from the resume (rule 1 as a check). Returns how many were dropped. */
export function keepCopied(source: string, out: ParseResumeOutput): { output: ParseResumeOutput; dropped: number } {
  const ok = fromText(source);
  let dropped = 0;
  const keep = <T>(list: T[], test: (x: T) => boolean) =>
    list.filter((x) => {
      const pass = test(x);
      if (!pass) dropped++;
      return pass;
    });
  const bullets = (b: string[]) => keep(b, (x) => ok(x, true));
  const output: ParseResumeOutput = {
    education: keep(out.education, (e) => ok(e.institution)),
    experience: keep(out.experience, (e) => ok(e.company) && ok(e.title)).map((e) => ({ ...e, bullets: bullets(e.bullets) })),
    projects: keep(out.projects, (p) => ok(p.name)).map((p) => ({ ...p, tech: keep(p.tech, (t) => ok(t)), bullets: bullets(p.bullets) })),
    skills: keep(out.skills, (s) => ok(s)),
    certifications: keep(out.certifications, (c) => ok(c.name, true)),
    languages: keep(out.languages, (l) => ok(l)),
  };
  return { output, dropped };
}

export const parseResumePrompt: PromptSpec<ParseResumeInput, ParseResumeOutput> = {
  id: 'parse_resume',
  version: '1.0.0',
  system,
  buildPrompt: ({ text }) => `Resume:\n"""\n${text}\n"""`,
  schema: parseResumeOutputSchema,
  // Invented entries are dropped by keepCopied afterwards rather than failing the whole resume.
  validate: () => [],
};
