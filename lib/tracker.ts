// Edit tracking (section 8.5). Keeps every field's latest value in memory from the moment Fill runs or the
// user starts typing, so answers survive SPAs that unmount the form on submit. Runs in the content script.
import type { CapturedField } from './answers';
import type { FieldType } from './fieldTypes';
import type { FillDecision, FillSource, FillStatus } from './matcher';
import type { PageMetrics } from './metrics';
import { currentValueOf, type FieldHandle } from './scanner';
import type { ScannedField } from './types';

interface Entry {
  field: ScannedField;
  handle: FieldHandle;
  fieldType?: FieldType;
  autoValue?: string;
  /** `autoValue` was only suggested, and the user has not accepted it. */
  suggested?: boolean;
  source: FillSource;
  value: string;
  edited: boolean;
  flushedValue?: string;
  /** Already had a value before Fill and was left as is: not part of the fill metrics. */
  prefilled: boolean;
  /** Its element now asks another question (multi-step forms): the last value seen is the answer. */
  frozen?: boolean;
}

const isLive = (e: Entry) => !e.frozen && e.handle.el.isConnected;
/** Unmounted fields keep their last known value. */
const valueOf = (e: Entry) => (isLive(e) ? currentValueOf(e.handle) : e.value);

/** What became of a field: kept as filled, kept as suggested, left to the user (typed, changed or blank), or had a value before. */
function markOf(e: Entry): FillStatus {
  if (e.prefilled && !e.edited) return 'skipped';
  if (e.autoValue === undefined || valueOf(e) !== e.autoValue) return 'needs_you';
  return e.suggested ? 'suggested' : 'filled';
}

export class EditTracker {
  private entries = new Map<string, Entry>();
  /** While ApplyMind itself sets values, input events are not user edits. */
  suppress = false;
  startedAt?: number;

  get size(): number {
    return this.entries.size;
  }

  /** Registers scanned fields; with decisions, records what ApplyMind filled. Keeps edits already tracked. */
  register(fields: ScannedField[], handles: Map<string, FieldHandle>, decisions?: FillDecision[]): void {
    this.startedAt ??= Date.now();
    const byId = new Map(decisions?.map((d) => [d.fieldId, d]));
    for (const f of fields) {
      const h = handles.get(f.fieldId);
      if (!h) continue;
      const d = byId.get(f.fieldId);
      const prev = this.entries.get(f.fieldId);
      const value = currentValueOf(h);
      for (const [id, e] of this.entries) if (id !== f.fieldId && e.handle.el === h.el) e.frozen = true;
      const filled = d && (d.status === 'filled' || d.status === 'suggested') && d.value !== undefined;
      this.entries.set(f.fieldId, {
        field: f,
        handle: h,
        fieldType: d?.fieldType ?? prev?.fieldType,
        autoValue: filled ? value : prev?.autoValue,
        suggested: filled ? d!.status === 'suggested' : prev?.suggested,
        source: filled ? d!.source : (prev?.source ?? 'none'),
        value,
        edited: prev?.edited ?? false,
        flushedValue: prev?.flushedValue,
        prefilled: prev && (prev.prefilled || prev.edited || prev.autoValue !== undefined) ? prev.prefilled : d?.status === 'skipped',
      });
    }
  }

  private find(target: EventTarget | null): Entry | undefined {
    if (!(target instanceof Element)) return undefined;
    for (const e of this.entries.values()) {
      const h = e.handle;
      if (e.frozen) continue;
      if (h.el === target || h.el.contains(target) || h.container.contains(target) || h.choices?.some((c) => c.el === target || c.el.contains(target))) {
        return e;
      }
    }
    return undefined;
  }

  /** Call on input/change events. Returns true if the event belonged to a tracked field. */
  onEvent(target: EventTarget | null): boolean {
    if (this.suppress) return false;
    const e = this.find(target);
    if (!e) return false;
    e.value = currentValueOf(e.handle);
    e.edited = e.autoValue === undefined ? e.value !== '' : e.value !== e.autoValue;
    return true;
  }

  /** The user set or accepted a value through the side panel. */
  markUserChoice(fieldId: string): void {
    const e = this.entries.get(fieldId);
    if (!e) return;
    e.value = currentValueOf(e.handle);
    e.edited = e.value !== e.autoValue;
    e.suggested = false;
  }

  /** ApplyMind replaced its own draft (Try again, Shorter, Longer): the new text is what the user's edits are compared with. */
  markRedrafted(fieldId: string): void {
    const e = this.entries.get(fieldId);
    if (!e) return;
    e.value = e.autoValue = currentValueOf(e.handle);
    e.source = 'ai';
    e.suggested = true;
    e.edited = false;
  }

  /** Revert all put the old values back: nothing counts as auto-filled any more. */
  forgetFills(): void {
    for (const e of this.entries.values()) {
      e.autoValue = undefined;
      e.source = 'none';
      if (isLive(e)) e.value = currentValueOf(e.handle);
      e.edited = false;
    }
  }

  /** Is one of this form's controls tracked? (A search box's form on the same page is not the application.) */
  ownsForm(form: EventTarget | null): boolean {
    if (!(form instanceof Element)) return false;
    return [...this.entries.values()].some((e) => form.contains(e.handle.el));
  }

  /** Fill metrics for this page load (section 12). */
  metrics(): PageMetrics {
    const m: PageMetrics = { fieldsTotal: 0, fieldsAutoFilled: 0, fieldsUserEdited: 0 };
    for (const e of this.entries.values()) {
      const mark = markOf(e);
      if (mark === 'skipped') continue;
      m.fieldsTotal++;
      if (mark !== 'needs_you') m.fieldsAutoFilled++;
      else if (e.autoValue !== undefined || valueOf(e).trim() !== '') m.fieldsUserEdited++;
    }
    return m;
  }

  /** The form strip as it is now, in page order, for the Tracker. */
  marks(): FillStatus[] {
    return [...this.entries.values()].map(markOf);
  }

  /** Latest values (re-read from the DOM where still mounted) that changed since the last flush. */
  snapshot(): CapturedField[] {
    const out: CapturedField[] = [];
    for (const e of this.entries.values()) {
      if (isLive(e)) {
        e.value = currentValueOf(e.handle);
        if (e.autoValue !== undefined) e.edited = e.value !== e.autoValue;
      }
      if (!e.value.trim() || e.value === e.flushedValue) continue;
      out.push({
        fieldId: e.field.fieldId,
        label: e.field.label,
        kind: e.field.kind,
        ...(e.field.options ? { options: e.field.options } : {}),
        ...(e.fieldType ? { fieldType: e.fieldType } : {}),
        value: e.value,
        ...(e.autoValue !== undefined ? { autoValue: e.autoValue } : {}),
        source: e.source,
        edited: e.edited,
      });
    }
    return out;
  }

  markFlushed(entries: CapturedField[]): void {
    for (const c of entries) {
      const e = this.entries.get(c.fieldId);
      if (e) e.flushedValue = c.value;
    }
  }
}
