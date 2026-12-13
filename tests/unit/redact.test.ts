import { describe, expect, it } from 'vitest';
import { assertNoPII, makeRedactor, PIILeakError, removeCompany } from '@/lib/redact';
import type { Profile } from '@/lib/types';

const id: Profile['identity'] = {
  fullName: 'Asha Example',
  firstName: 'Asha',
  lastName: 'Example',
  email: 'asha.example99@gmail.com',
  phone: '+91 98765 43210',
  altPhone: '9123456780',
  dob: '2003-01-15',
  address: '12 Example Road, Shivaji Nagar, Pune',
  city: 'Pune',
  state: 'Maharashtra',
  pincode: '411005',
  linkedin: 'https://linkedin.com/in/asha-example-01',
  github: 'https://github.com/ashaex',
  portfolio: 'https://asha.dev',
};

const r = makeRedactor(id);
const clean = (s: string) => {
  const out = r.redact(s);
  expect(() => assertNoPII(out, id), `leaked from: ${s}\n→ ${out}`).not.toThrow();
  return out;
};

const ADVERSARIAL = [
  'Call me on 98765 43210 or +91-98765-43210 or 919876543210 or 098765 43210',
  'My alternate is 91234 56780.',
  'Reach me at asha.example99@gmail.com, or ASHA.EXAMPLE99@GMAIL.COM.',
  'Other mail: someone.else@company.co.in (not mine)',
  'Portfolio: https://asha.dev/projects and asha.dev',
  'see linkedin.com/in/asha-example-01 and github.com/ashaex/doc-qa',
  'handle asha-example-01 on LinkedIn',
  'I am Asha Example, ASHA EXAMPLE, asha example. Asha led the team.',
  'Born 2003-01-15, i.e. 15/01/2003 or 15-1-2003 or 15 January 2003 or Jan 15, 2003',
  'Lives at 12 Example Road, Shivaji Nagar, Pune - Pin code: 411005',
  'PIN 411 005',
  'Random phone 7000012345 in an old answer',
  'Visit www.example.org/apply for details',
];

describe('redact', () => {
  it.each(ADVERSARIAL)('removes PII: %s', (s) => {
    clean(s);
  });

  it('uses readable placeholders and keeps useful context', () => {
    expect(clean('I am Asha Example from Pune, email asha.example99@gmail.com')).toBe(
      'I am {NAME} from Pune, email {EMAIL}',
    );
    expect(clean('Expected stipend ₹150000 per month')).toBe('Expected stipend ₹150000 per month');
    expect(clean('Built a model with 0.86 AUC on 50k records')).toBe('Built a model with 0.86 AUC on 50k records');
  });

  it('does not eat words that merely contain a name part', () => {
    expect(clean('Examples of my work: Ashanti project')).toBe('Examples of my work: Ashanti project');
  });

  it('restores the name locally', () => {
    expect(r.restore('Hi, I am {NAME}.')).toBe('Hi, I am Asha Example.');
  });

  it('ignores TODO placeholders in the profile', () => {
    const todo = makeRedactor({ ...id, email: 'TODO', phone: 'TODO' });
    expect(todo.redact('TODO list for the project')).toBe('TODO list for the project');
  });
});

describe('assertNoPII', () => {
  it.each([
    'mail asha.example99@gmail.com',
    'phone 98765-43210',
    'name Asha',
    'pin 411005',
    'dob 15/01/2003',
    'https://anything.example',
  ])('throws on: %s', (s) => {
    expect(() => assertNoPII(s, id)).toThrow(PIILeakError);
  });

  it('passes clean text', () => {
    expect(() => assertNoPII('Why do you want to join {COMPANY} as {ROLE}?', id)).not.toThrow();
  });
});

describe('removeCompany', () => {
  it('replaces the company name and its short form', () => {
    expect(removeCompany('I love Unessa Foundation; Unessa does great work.', 'Unessa Foundation')).toBe(
      'I love {COMPANY}; {COMPANY} does great work.',
    );
    expect(removeCompany('Joining Acme Pvt Ltd excites me', 'Acme Pvt Ltd')).toBe('Joining {COMPANY} excites me');
  });

  it('leaves text alone when the company is unknown', () => {
    expect(removeCompany('text', undefined)).toBe('text');
  });
});
