// @vitest-environment jsdom
// Secrets, toggle buttons, re-used elements (multi-step forms) and the Assist watcher.
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { planAnswerChanges } from '@/lib/answers';
import { AssistWatcher } from '@/lib/assist';
import { parseBackup } from '@/lib/backup';
import { ApplyMindDB } from '@/lib/db';
import { Filler } from '@/lib/filler';
import { assertNoPII, makeRedactor } from '@/lib/redact';
import { currentValueOf, scan } from '@/lib/scanner';
import { isNeverStored, isSecretLabel } from '@/lib/secrets';
import { pickAdapter } from '@/lib/sites';
import { readJobInfo } from '@/lib/jobInfo';
import { EditTracker } from '@/lib/tracker';
import type { Answer, Profile } from '@/lib/types';

const identity: Profile['identity'] = { fullName: 'Asha Rao', firstName: 'Asha', lastName: 'Rao', email: 'asha@example.com', phone: '9000000000', city: 'Pune', state: 'Maharashtra' };
const capture = (label: string, value: string) => ({ fieldId: label, label, kind: 'text' as const, value, source: 'none' as const, edited: true });
const save = (entries: ReturnType<typeof capture>[]) => planAnswerChanges(entries, [], { site: 's', redactor: makeRedactor(identity), now: 1 }).create.map((a) => a.question);
const answer = (id: string, question: string): Answer => ({
  id, question, fieldType: 'unknown', embedding: [], embeddingModel: '', answer: 'x', type: 'semi_fixed', locked: false, draftOnly: false,
  needsConfirm: false, timesUsed: 1, lastUsed: 1, sourceSite: 's', createdAt: 1, updatedAt: 1,
});

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('secrets', () => {
  it('never scans passwords, codes, card fields or site search', () => {
    document.body.innerHTML = `
      <label for="a">Password</label><input id="a" type="password">
      <label for="b">Secret</label><input id="b" type="text" name="user_password">
      <label for="c">Enter OTP</label><input id="c">
      <label for="d">Code</label><input id="d" autocomplete="one-time-code">
      <label for="e">Card</label><input id="e" autocomplete="cc-number">
      <label for="g">Jobs</label><input id="g" type="search">
      <form role="search"><label for="h">Skills</label><input id="h"></form>
      <label for="i">PAN number</label><input id="i">
      <label for="j">City</label><input id="j">`;
    expect(scan(document).fields.map((f) => f.label)).toEqual(['PAN number', 'City']);
  });

  it('never stores them, nor ID and bank numbers', () => {
    const typed = ['Password', 'Confirm password', 'Enter the OTP sent to you', 'Aadhaar number', 'PAN Number', 'Bank account number', 'Do you have a passport?', 'Favourite tool'];
    expect(save(typed.map((l) => capture(l, 'x1')))).toEqual(['Favourite tool', 'Do you have a passport?']);
    expect(isNeverStored('Name (as per Aadhaar)')).toBe(false);
    expect(isSecretLabel('What is your notice period?')).toBe(false);
  });

  it('removes passwords saved by v1.0.0, and does not restore them from a backup', async () => {
    const name = `upgrade-${Math.random()}`;
    const old = new Dexie(name);
    old.version(1).stores({ profile: 'id', answers: 'id, fieldType, type, sourceSite, lastUsed', applications: 'id, company, role, site, status, appliedOn', resumeVersions: 'id, applicationId, track, createdOn', requestLog: 'id, timestamp, task', pinnedJd: 'id' });
    await old.table('answers').bulkAdd([answer('1', 'Password'), answer('2', 'Which tools do you use?')]);
    old.close();
    const now = new ApplyMindDB(name);
    expect((await now.answers.toArray()).map((a) => a.id)).toEqual(['2']);
    now.close();

    const file = { format: 'applymind-backup', version: 1, exportedAt: '2026-12-01T00:00:00.000Z', settings: {}, tables: { answers: [answer('1', 'Password'), answer('2', 'Tools?')] } };
    const parsed = parseBackup(JSON.stringify(file));
    expect(parsed.ok && (parsed.backup.tables.answers as Answer[]).map((a) => a.id)).toEqual(['2']);
  });

  it('catches an email on every call, not only the first', () => {
    for (let i = 0; i < 3; i++) expect(() => assertNoPII('write to someone.else@corp.test', identity)).toThrow(/email/);
  });
});

describe('Ashby', () => {
  const load = () => {
    const doc = new DOMParser().parseFromString(readFileSync('tests/fixtures/ashby/synthetic-application.html', 'utf8'), 'text/html');
    document.title = doc.title;
    document.body.innerHTML = doc.body.innerHTML;
    for (const s of doc.querySelectorAll('script')) (0, eval)(`{${s.textContent ?? ''}}`);
    const adapter = pickAdapter('https://jobs.ashbyhq.com/acme/1/application');
    return { adapter, ...scan(document, adapter) };
  };

  it('reads question titles, required marks, toggle buttons and the job', () => {
    const { fields, adapter } = load();
    expect(fields.map((x) => [x.label, x.kind])).toEqual([
      ['Autofill from resume (optional)', 'file'], ['Name', 'text'], ['Email', 'email'], ['Location', 'combobox'],
      ['When can you start a new role?', 'text'], ['Are you comfortable with a hybrid work setup?', 'radio'],
      ['Will you now or in the future require sponsorship?', 'radio'],
      ['What percentage of time do you generally enjoy spending coding?', 'text'], ['What technical domain do you prefer?', 'radio'],
      ['Additional Information', 'textarea'],
    ]);
    expect(fields.find((x) => x.label === 'Name')!.required).toBe(true);
    expect(fields.find((x) => x.label.startsWith('When'))!.required).toBe(false);
    expect(readJobInfo(document, adapter)).toEqual({ company: 'Acme Labs', role: 'AI Engineer' });
  });

  it('presses a toggle button whose state changes late, and reverts it', async () => {
    const { fields, handles } = load();
    const h = handles.get(fields.find((x) => x.label.includes('hybrid'))!.fieldId)!;
    const filler = new Filler();
    expect(await filler.setValue(h, 'Yes')).toEqual({ ok: true });
    expect(currentValueOf(h)).toBe('Yes');
    await filler.revertAll();
    await new Promise((r) => setTimeout(r, 60));
    expect(currentValueOf(h)).toBe('');
  });

  it('ignores toolbars of toggle buttons around an editor', () => {
    document.body.innerHTML = '<div role="group"><button aria-pressed="false">B</button><button aria-pressed="false">I</button><textarea aria-label="Note"></textarea></div>';
    expect(scan(document).fields.map((x) => x.kind)).toEqual(['textarea']);
  });
});

describe('a box re-used for the next question', () => {
  it('gets a new id, keeps the first answer, and survives small label changes', () => {
    document.body.innerHTML = '<p id="q">Notice period</p><input id="x" aria-labelledby="q">';
    const q = document.getElementById('q')!;
    const x = document.getElementById('x') as HTMLInputElement;
    const tracker = new EditTracker();
    const first = scan(document);
    tracker.register(first.fields, first.handles);
    x.value = '30 days';
    tracker.onEvent(x);

    q.textContent = 'Notice period (2/10)';
    expect(scan(document).fields[0]!.fieldId).toBe(first.fields[0]!.fieldId);

    q.textContent = 'Favourite tool';
    x.value = '';
    const second = scan(document);
    expect(second.fields[0]!.fieldId).not.toBe(first.fields[0]!.fieldId);
    tracker.register(second.fields, second.handles);
    x.value = 'Notion';
    tracker.onEvent(x);
    expect(tracker.snapshot().map((e) => [e.label, e.value])).toEqual([['Notice period', '30 days'], ['Favourite tool', 'Notion']]);
  });
});

describe('AssistWatcher', () => {
  let w: AssistWatcher;
  const fill = vi.fn(async () => undefined);
  const onNew = vi.fn();
  const chip = () => document.getElementById('applymind-assist')?.shadowRoot?.querySelector('button')?.textContent;
  const settle = () => new Promise((r) => setTimeout(r, 40));
  beforeEach(() => {
    fill.mockClear();
    onNew.mockClear();
    document.body.innerHTML = '<label for="a">City</label><input id="a">';
    w = new AssistWatcher({ scan: () => scan(document), fill, onNew, debounceMs: 5 });
    w.resume(scan(document).fields.map((x) => x.fieldId));
  });
  afterEach(() => w.stop());

  it('offers only fields that are new, empty and not uploads', async () => {
    w.start();
    await settle();
    expect(chip()).toBeUndefined();
    document.body.insertAdjacentHTML('beforeend', '<div><label for="f">Resume</label><input id="f" type="file"><label for="p">Pre</label><input id="p" value="x"></div>');
    await settle();
    expect(chip()).toBeUndefined();
    expect(onNew).toHaveBeenCalledTimes(1);
    document.body.insertAdjacentHTML('beforeend', '<div><label for="b">State</label><input id="b"><label for="c">Pincode</label><input id="c"></div>');
    await settle();
    expect(chip()).toBe('Fill 2 new fields');
  });

  it('ignores clicks made by a script, stays quiet during a fill, and goes away on stop', async () => {
    w.start();
    document.body.insertAdjacentHTML('beforeend', '<div><label for="b">State</label><input id="b"></div>');
    await settle();
    expect(chip()).toBe('Fill this question');
    document.getElementById('applymind-assist')!.shadowRoot!.querySelector('button')!.click();
    expect(fill).not.toHaveBeenCalled();
    w.pause();
    expect(chip()).toBeUndefined();
    document.body.insertAdjacentHTML('beforeend', '<div><label for="c">Pincode</label><input id="c"></div>');
    await settle();
    expect(chip()).toBeUndefined();
    w.resume([]);
    await settle();
    expect(chip()).toBe('Fill 2 new fields');
    w.stop();
    expect(chip()).toBeUndefined();
  });
});
