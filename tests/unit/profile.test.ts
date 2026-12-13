import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { findProfileTodos, parseProfileJson } from '@/lib/profile';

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
