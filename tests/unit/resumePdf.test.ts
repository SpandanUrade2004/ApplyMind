// The exported PDF: page count, selectable text in reading order, characters the standard fonts lack.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, it } from 'vitest';
import { parseProfileJson } from '@/lib/profile';
import { contactLines, pdfSafe, renderResume } from '@/lib/resumePdf';
import { buildResume, defaultEntries } from '@/lib/tailor';
import type { TailoredResume } from '@/lib/types';

const parsed = parseProfileJson(readFileSync('data/profile.example.json', 'utf8'));
if (!parsed.ok) throw new Error('profile');
const profile = parsed.profile;
const match = { matched: ['Python'], matchedAs: {}, missing: ['Kubernetes'], score: 50, groups: [] };
const resume = buildResume(profile, { company: 'Acme', role: 'AI Intern', url: '', text: 'jd' }, match, {
  track: 'ai_engineering', included: defaultEntries(profile, 'ai_engineering'), bullets: [],
});

async function read(blob: Blob): Promise<{ pages: number; text: string }> {
  const task = getDocument({ data: new Uint8Array(await blob.arrayBuffer()) });
  const doc = await task.promise;
  let text = '';
  for (let i = 1; i <= doc.numPages; i++) {
    const c = await (await doc.getPage(i)).getTextContent();
    text += c.items.map((x) => ('str' in x ? x.str + (x.hasEOL ? '\n' : '') : '')).join('') + '\n';
  }
  const pages = doc.numPages;
  await task.destroy();
  return { pages, text };
}

describe('resume PDF', () => {
  it('has selectable text under standard headings, in order, and no missing skill', async () => {
    const { blob, pageCount } = await renderResume(resume, profile.identity);
    if (process.env.PDF_OUT) {
      mkdirSync(process.env.PDF_OUT, { recursive: true });
      writeFileSync(`${process.env.PDF_OUT}/resume.pdf`, new Uint8Array(await blob.arrayBuffer()));
    }
    const { pages, text } = await read(blob);
    expect(pageCount).toBe(1);
    expect(pages).toBe(1);
    const at = ['Asha Example', 'Summary', 'Skills', 'Experience', 'Projects', 'Education', 'Certifications'].map((h) => text.indexOf(h));
    expect(at.every((x) => x >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(text).toContain('asha@example.com');
    expect(text.replace(/\s+/g, ' ')).toContain('Built a churn prediction model in Python and scikit-learn');
    expect(text).not.toContain('Kubernetes');
  });

  it('counts the pages of a long resume like a PDF reader does', async () => {
    const long: TailoredResume = { ...resume, projects: Array.from({ length: 14 }, (_, i) => ({ name: `P${i}`, tech: ['Python'], bullets: Array.from({ length: 5 }, () => 'Built a thing that does a thing '.repeat(4)) })) };
    const { blob, pageCount } = await renderResume(long, profile.identity);
    expect(pageCount).toBeGreaterThan(1);
    expect((await read(blob)).pages).toBe(pageCount);
  });

  it('writes out symbols Helvetica cannot draw', () => {
    expect(pdfSafe('Saved ₹5 lakh → 20% – “fast”')).toBe('Saved INR 5 lakh -> 20% – “fast”');
    expect(pdfSafe('Łódź café 😀')).toBe('ódz café ');
  });

  it('leaves TODO contact details out', () => {
    expect(contactLines({ ...profile.identity, phone: 'TODO' }).join()).not.toMatch(/TODO/);
  });
});
