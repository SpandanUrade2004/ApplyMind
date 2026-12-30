import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { EMPTY_PROFILE, findProfileTodos, moveItem, parseProfileJson, profileProblems, sameData, sectionEmpty, sectionOf, tidyProfile } from '@/lib/profile';
import { matchByRules } from '@/lib/matcher';
import { addResumeItems, resumeItems } from '@/lib/resume';
import type { ParseResumeOutput } from '@/lib/prompts/parse_resume';
import type { Profile } from '@/lib/types';
import { answerYesNo } from '@/lib/yesNo';

const example = (): Profile => {
  const r = parseProfileJson(readFileSync('data/profile.example.json', 'utf8'));
  if (!r.ok) throw new Error('example profile');
  return r.profile;
};

describe('profile import', () => {
  it('accepts the committed example profile with no TODOs', () => {
    const r = parseProfileJson(readFileSync('data/profile.example.json', 'utf8'));
    expect(r.ok).toBe(true);
    if (r.ok) expect(findProfileTodos(r.profile)).toEqual([]);
  });

  // The local profile changes as the user fills it in: only check that it is valid.
  it.runIf(existsSync('data/profile.local.json'))('accepts the local profile', () => {
    const r = parseProfileJson(readFileSync('data/profile.local.json', 'utf8'));
    expect(r.ok ? [] : r.errors).toEqual([]);
    if (r.ok) expect(Array.isArray(findProfileTodos(r.profile))).toBe(true);
  });

  it('reports TODO fields', () => {
    const raw = JSON.parse(readFileSync('data/profile.example.json', 'utf8')) as { identity: Record<string, string>; skills: unknown[] };
    raw.identity.email = 'TODO';
    raw.skills = [];
    const r = parseProfileJson(JSON.stringify(raw));
    if (!r.ok) throw new Error(r.errors.join('\n'));
    const todos = findProfileTodos(r.profile);
    expect(todos).toContain('identity.email');
    expect(todos).toContain('skills (none added yet)');
  });

  it('fills id and updatedAt when missing', () => {
    const raw = JSON.parse(readFileSync('data/profile.example.json', 'utf8')) as Record<string, unknown>;
    delete raw.id;
    delete raw.updatedAt;
    const r = parseProfileJson(JSON.stringify(raw));
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.profile.id).toBe('me');
      expect(r.profile.updatedAt).toBeGreaterThan(0);
    }
  });

  it('rejects bad JSON and bad shapes with readable errors', () => {
    const bad = parseProfileJson('{ not json');
    expect(bad.ok).toBe(false);
    const wrong = parseProfileJson(JSON.stringify({ identity: {} }));
    expect(wrong.ok).toBe(false);
    if (!wrong.ok) expect(wrong.errors.some((e) => e.startsWith('identity.fullName'))).toBe(true);
  });
});

describe('what a profile is missing', () => {
  it('an empty profile lists every section that needs something, and only those', () => {
    const todos = findProfileTodos(EMPTY_PROFILE);
    expect([...new Set(todos.map(sectionOf))]).toEqual(['contact', 'education', 'skills', 'preferences']); // no job or project is fine
    expect(todos).toContain('identity.city');
    expect([sectionEmpty(EMPTY_PROFILE, 'experience'), sectionEmpty(EMPTY_PROFILE, 'more'), sectionEmpty(example(), 'more')]).toEqual([true, true, false]);
  });

  it('names empty bullets, entries without bullets, and scores never entered', () => {
    const p = example();
    p.experience[0]!.bullets.push({ id: 'x', text: ' ', tracks: [] });
    p.projects[0]!.bullets = [];
    p.education[1]!.score.value = 0;
    expect(findProfileTodos(p)).toEqual(['education[1].score', 'experience[0].bullets[1].text', 'projects[0].bullets']);
  });

  it('a score that was never entered is not filled into forms, and answers no cut-off question', () => {
    const p = example();
    p.education[0]!.score.value = 0;
    const field = { fieldId: 'f', kind: 'text' as const, label: 'CGPA', required: true, currentValue: '' };
    expect(matchByRules([field], example())[0]).toMatchObject({ status: 'filled', value: '8.1' });
    expect(matchByRules([field], p)[0]!.status).toBe('needs_you');
    expect(answerYesNo('Is your CGPA above 7?', example())?.value).toBe('Yes');
    expect(answerYesNo('Is your CGPA above 7?', p)).toBeUndefined();
  });
});

describe('saving a profile', () => {
  it('says what to fix, where, in words', () => {
    const p = example();
    p.identity.fullName = '';
    p.experience[0]!.start = '';
    p.education[0]!.endYear = 0;
    p.education[1]!.score = { kind: 'cgpa', value: 82.5, outOf: 10 };
    p.education[2]!.startYear = 2020; // ended in 2019
    expect(Object.fromEntries(profileProblems(p).map((x) => [x.path, x.message]))).toEqual({
      'identity.fullName': 'Fill this in.',
      'experience[0].start': 'Pick a month.',
      'education[0].endYear': 'Enter a year, like 2024.',
      'education[1].score.value': 'This is more than 10, the highest possible score.',
      'education[2].endYear': 'This is before the start year.',
    });
    expect(profileProblems(example())).toEqual([]);
    const ended = example();
    ended.experience[0]!.end = '2024-01';
    expect(profileProblems(ended)).toEqual([{ path: 'experience[0].end', message: 'This is before the start.' }]);
  });

  it('drops rows nobody filled in, trims, and takes first and last name from the full name', () => {
    const p = example();
    Object.assign(p.identity, { fullName: ' Asha Rani Example ', firstName: '', lastName: '' });
    p.experience.push({ id: 'n', company: '', title: ' ', start: '', bullets: [{ id: 'b', text: '', tracks: [] }], tracks: [] });
    p.projects.push({ id: 'half', name: '', tech: [], bullets: [{ id: 'c', text: 'Made a thing', tracks: [] }], tracks: [] });
    p.skills.push({ name: ' ', aliases: [], group: '', tracks: [] });
    const t = tidyProfile(p);
    expect(t.identity).toMatchObject({ fullName: 'Asha Rani Example', firstName: 'Asha', lastName: 'Example' });
    expect([t.experience.length, t.projects.length, t.skills.length]).toEqual([1, 2, 3]); // a half-filled row is kept, and reported
    expect(profileProblems(t).map((x) => x.path)).toEqual(['projects[1].name']);
  });

  it('knows an edit that was undone from a change', () => {
    const p = example();
    const { dob, ...rest } = p.identity;
    expect(sameData({ ...p, identity: { ...rest, dob } }, p)).toBe(true); // key order
    expect(sameData({ a: undefined, b: [1] }, { b: [1] })).toBe(true);
    expect(sameData({ b: [1, 2] }, { b: [1] })).toBe(false);
    expect(sameData({ b: [] }, { b: {} })).toBe(false);
  });

  it('moves one item and leaves the rest in order', () => {
    expect(moveItem(['a', 'b', 'c'], 0, 2)).toEqual(['b', 'c', 'a']);
    expect(moveItem(['a', 'b', 'c'], 2, 0)).toEqual(['c', 'a', 'b']);
    expect(moveItem(['a', 'b'], 0, 5)).toEqual(['a', 'b']);
  });
});

describe('resume, item by item', () => {
  const parsed: ParseResumeOutput = {
    education: [{ level: 'ug', institution: 'City Institute', board: null, degree: 'B.Tech', branch: null, startYear: null, endYear: null, scoreKind: null, scoreValue: null, scoreOutOf: null }],
    experience: [
      { company: 'Hooli', title: 'Ambassador', mode: null, start: null, end: null, bullets: ['Ran 3 workshops'] },
      { company: 'hooli', title: 'ambassador', mode: null, start: '2024-01', end: null, bullets: [] },
    ],
    projects: [{ name: 'Bus Tracker', tech: ['React'], bullets: ['Built a map'] }],
    skills: ['Python', 'python', 'SQL'],
    certifications: [],
    languages: ['Hindi'],
  };

  it('offers entries without dates instead of losing them, and says what is missing', () => {
    const { items } = resumeItems(EMPTY_PROFILE, {}, parsed);
    expect(items.map((i) => [i.section, i.title, i.missing])).toEqual([
      ['education', 'B.Tech', 'the end year and the score'],
      ['experience', 'Ambassador, Hooli', 'the start month'], // listed twice in the resume, offered once
      ['projects', 'Bus Tracker', undefined],
      ['skills', 'Python', undefined],
      ['skills', 'SQL', undefined],
      ['more', 'Hindi', undefined],
    ]);
    const all = addResumeItems(EMPTY_PROFILE, items);
    expect(findProfileTodos(all)).toEqual(expect.arrayContaining(['education[0].endYear', 'education[0].score', 'experience[0].start']));
    expect(profileProblems(all).map((p) => p.path)).toContain('experience[0].start'); // cannot be saved without it
  });

  it('adds only what was ticked and never touches what is there', () => {
    const p = example();
    const { items } = resumeItems(p, { fullName: 'Someone Else', email: 'x@example.org', portfolio: 'https://asha.example.org' }, parsed);
    const chosen = items.filter((i) => i.title === 'Website' || i.title === 'Bus Tracker');
    const next = addResumeItems(p, chosen);
    expect(next.identity).toEqual({ ...p.identity, portfolio: 'https://asha.example.org' });
    expect(next.projects.map((x) => x.name)).toEqual(['Doc Q&A Bot', 'Bus Tracker']);
    expect({ ...next, identity: p.identity, projects: p.projects }).toEqual(p);
  });
});
