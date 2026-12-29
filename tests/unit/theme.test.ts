// The colour tokens: readable in both themes, and the only colours the interface uses.
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { outlineFor, PAGE_COLORS } from '@/lib/pageMarks';
import { DEFAULT_SETTINGS, settingsSchema } from '@/lib/schemas';
import { toTheme } from '@/lib/theme';

const css = readFileSync('assets/tailwind.css', 'utf8');
const tokens = new Map([...css.matchAll(/--color-([\w-]+): light-dark\((#[0-9a-f]{6}), (#[0-9a-f]{6})\)/g)].map((m) => [m[1]!, [m[2]!, m[3]!] as const]));

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};

/** Text and what it is printed on. */
const TEXT: Array<[string, string]> = [
  ...['background', 'surface', 'muted'].flatMap((on): Array<[string, string]> => [
    ['foreground', on],
    ['muted-foreground', on],
    ['primary', on],
  ]),
  ...['filled', 'needs'].flatMap((c): Array<[string, string]> => [[c, 'background'], [c, 'surface'], [c, `${c}-tint`]]),
  ['foreground', 'filled-tint'],
  ['foreground', 'needs-tint'],
  ['foreground', 'check-tint'],
  ['muted-foreground', 'check-tint'],
  ['check-foreground', 'check'],
  ['primary-foreground', 'primary'],
  ['needs-foreground', 'needs'],
];

describe.each([['light', 0], ['dark', 1]] as const)('%s theme', (_name, i) => {
  it.each(TEXT)('%s on %s is readable', (text, on) => {
    expect(contrast(tokens.get(text)![i], tokens.get(on)![i])).toBeGreaterThanOrEqual(4.5);
  });
  it.each(['background', 'surface'])('input borders show on %s', (on) => {
    expect(contrast(tokens.get('input')![i], tokens.get(on)![i])).toBeGreaterThanOrEqual(3);
  });
});

describe.each([['light', 0, ['#ffffff', '#f6f8fb', '#f1f3f4']], ['dark', 1, ['#141a28', '#000000', '#2b2b2b']]] as const)('marks on a %s job page', (name, i, pages) => {
  it('use the interface colours', () => {
    for (const [token, color] of Object.entries(PAGE_COLORS[name])) expect([token, color]).toEqual([token, tokens.get(token)![i]]);
  });
  it.each(['filled', 'suggested', 'needs_you'] as const)('the line of a %s field shows', (status) => {
    const color = /#[0-9a-f]{6}/.exec(outlineFor(status, name))![0];
    for (const page of pages) expect(contrast(color, page)).toBeGreaterThanOrEqual(4.5);
  });
});

it('no component has a colour of its own', () => {
  const files = ['components', 'entrypoints'].flatMap((dir) =>
    readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.tsx')).map((f) => path.join(dir, f)),
  );
  expect(files.length).toBeGreaterThan(15);
  const own = /(?:-|\b)(?:red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|pink|rose|slate|gray|zinc|neutral|stone)-\d{2,3}\b|\b(?:bg|text|border|fill|stroke)-(?:white|black)\b|#[0-9a-f]{3,8}\b(?=['"\s\]])|\b(?:rgba?|hsla?|oklch)\(/gi;
  const found = files.flatMap((f) => (readFileSync(f, 'utf8').match(own) ?? []).map((c) => `${f}: ${c}`));
  expect(found).toEqual([]);
});

it('settings from before themes follow the system', () => {
  expect(DEFAULT_SETTINGS.theme).toBe('system');
  expect(settingsSchema.parse({ model: 'x' }).theme).toBe('system');
  expect(toTheme(undefined)).toBe('system');
  expect(toTheme('sepia')).toBe('system');
  expect(toTheme('dark')).toBe('dark');
});
