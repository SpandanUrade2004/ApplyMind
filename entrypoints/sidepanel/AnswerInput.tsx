// The control for one field in the side panel. Dropdowns, radios and checkboxes offer the form's own options.
import { Input, Select, Textarea } from '@/components/ui/form';
import { isWritten } from '@/lib/matcher';
import type { FillReportItem } from '@/lib/messages';
import { splitChoices } from '@/lib/utils';

/** More options than this go in a dropdown. */
const MAX_RADIOS = 8;
const LINE_TYPES: Partial<Record<NonNullable<FillReportItem['kind']>, string>> = { date: 'date', number: 'number', email: 'email', tel: 'tel' };

/** Uploads and consent boxes: always done on the page by the user. */
export const onPageOnly = (item: FillReportItem) => item.kind === 'file' || item.fieldType === 'consent_checkbox';

/** Typed answers, as opposed to picking from a list. */
export const isTyped = (item: FillReportItem) => !onPageOnly(item) && item.kind !== 'checkbox' && !item.options?.length;
export const isLongText = (item: FillReportItem) => item.kind === 'textarea' || isWritten(item);

/** What a field holds, in words. A tick box holds "true" or nothing. */
export function shownValue(item: FillReportItem): string {
  if (item.kind === 'checkbox' && !item.options?.length) return item.value === 'true' ? 'Ticked' : item.status === 'filled' && !onPageOnly(item) ? 'Not ticked' : '';
  return item.value ?? '';
}

interface Props {
  item: FillReportItem;
  /** undefined = nothing chosen yet. */
  value: string | undefined;
  onChange: (value: string) => void;
  /** Prefix that keeps radio groups of different rows apart. */
  name: string;
  disabled?: boolean;
}

export function AnswerInput({ item, value, onChange, name, disabled }: Props) {
  const label = item.label || 'Answer';
  const options = item.options ?? [];

  if (item.kind === 'checkbox' && options.length) {
    const chosen = splitChoices(value ?? '', options);
    const toggle = (o: string, on: boolean) => onChange(options.filter((x) => (x === o ? on : chosen.has(x))).join(', '));
    return (
      <Choices label={label} role="group">
        {options.map((o) => (
          <Choice key={o} type="checkbox" text={o} checked={chosen.has(o)} disabled={disabled} onChange={(on) => toggle(o, on)} />
        ))}
      </Choices>
    );
  }
  const single = item.kind === 'checkbox' ? [{ text: 'Tick it', value: 'true' }, { text: 'Leave it empty', value: '' }] : options.map((o) => ({ text: o, value: o }));
  if (single.length && single.length <= MAX_RADIOS) {
    return (
      <Choices label={label} role="radiogroup">
        {single.map((o) => (
          <Choice key={o.text} type="radio" name={name} text={o.text} checked={value === o.value} disabled={disabled} onChange={() => onChange(o.value)} />
        ))}
      </Choices>
    );
  }
  if (single.length) {
    return (
      <Select aria-label={label} value={value ?? ''} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
        <option value="" disabled>
          Choose…
        </option>
        {options.map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
      </Select>
    );
  }
  if (isLongText(item)) {
    return <Textarea data-draft aria-label={label} rows={(value?.length ?? 0) > 200 ? 9 : 4} value={value ?? ''} disabled={disabled} onChange={(e) => onChange(e.target.value)} />;
  }
  const type = LINE_TYPES[item.kind ?? 'text'] ?? 'text';
  return <Input aria-label={label} type={type} {...(type === 'number' ? { step: 'any' } : {})} value={value ?? ''} disabled={disabled} onChange={(e) => onChange(e.target.value)} />;
}

function Choices({ label, role, children }: { label: string; role: 'group' | 'radiogroup'; children: React.ReactNode }) {
  return (
    <div role={role} aria-label={label} className="flex flex-wrap gap-1.5">
      {children}
    </div>
  );
}

function Choice({ text, checked, disabled, onChange, ...input }: { type: 'radio' | 'checkbox'; name?: string; text: string; checked: boolean; disabled?: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="flex max-w-full cursor-pointer items-center gap-1.5 rounded-md border border-input bg-surface px-2 py-1 text-sm hover:bg-muted has-checked:border-primary has-checked:bg-muted has-disabled:opacity-50">
      <input {...input} checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span className="min-w-0 break-words">{text}</span>
    </label>
  );
}
