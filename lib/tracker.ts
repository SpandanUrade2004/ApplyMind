// Edit tracking (section 8.5). Keeps every field's latest value in memory from the moment Fill runs or the
// user starts typing, so answers survive SPAs that unmount the form on submit. Runs in the content script.
import type { CapturedField } from './answers';
import type { FieldType } from './fieldTypes';
import type { FillDecision, FillSource } from './matcher';
import { currentValueOf, type FieldHandle } from './scanner';
import type { ScannedField } from './types';

interface Entry {
  field: ScannedField;
  handle: FieldHandle;
  fieldType?: FieldType;
  autoValue?: string;
  source: FillSource;
  value: string;
  edited: boolean;
  flushedValue?: string;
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
      const filled = d && (d.status === 'filled' || d.status === 'suggested') && d.value !== undefined;
      this.entries.set(f.fieldId, {
        field: f,
        handle: h,
        fieldType: d?.fieldType ?? prev?.fieldType,
        autoValue: filled ? value : prev?.autoValue,
        source: filled ? d!.source : (prev?.source ?? 'none'),
        value,
        edited: prev?.edited ?? false,
        flushedValue: prev?.flushedValue,
      });
    }
  }

  private find(target: EventTarget | null): Entry | undefined {
    if (!(target instanceof Element)) return undefined;
    for (const e of this.entries.values()) {
      const h = e.handle;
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
  }

  /** Latest values (re-read from the DOM where still mounted) that changed since the last flush. */
  snapshot(): CapturedField[] {
    const out: CapturedField[] = [];
    for (const e of this.entries.values()) {
      if (e.handle.el.isConnected) {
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
