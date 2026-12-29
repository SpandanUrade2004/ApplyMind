// Adds an application that did not go through a fill: LinkedIn, email, a referral.
import { useState, type FormEvent } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/form';
import { findDuplicate, MANUAL_SOURCES, manualApplication, shortDate, toDateInput, type ManualEntry } from '@/lib/applications';
import { db } from '@/lib/db';
import { newId } from '@/lib/utils';

const FORM_ID = 'add-application';

export function AddApplication({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Add an application"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form={FORM_ID}>
            Add application
          </Button>
        </>
      }
    >
      <AddForm onDone={onClose} />
    </Dialog>
  );
}

function AddForm({ onDone }: { onDone: () => void }) {
  const [entry, setEntry] = useState<ManualEntry>(() => ({ role: '', company: '', source: MANUAL_SOURCES[0], link: '', appliedOn: toDateInput(Date.now()) }));
  const [error, setError] = useState('');
  const apps = useLiveQuery(() => db.applications.toArray(), []);
  const now = Date.now();
  const twin = findDuplicate(apps ?? [], entry.company, entry.role, now);
  const change = (patch: Partial<ManualEntry>) => {
    setEntry({ ...entry, ...patch });
    setError('');
  };

  async function submit(e: FormEvent) {
    e.preventDefault();
    const res = manualApplication(entry, newId(), Date.now());
    if (!res.ok) return setError(res.error);
    try {
      await db.applications.add(res.app);
      onDone();
    } catch (err) {
      setError(`Could not save it: ${(err as Error).message}`);
    }
  }

  return (
    <form id={FORM_ID} onSubmit={(e) => void submit(e)} noValidate className="flex flex-col gap-4">
      <p className="text-muted-foreground">For applications sent without ApplyMind. They are left out of your fill time.</p>
      <Field label="Role">
        <Input data-autofocus value={entry.role} onChange={(e) => change({ role: e.target.value })} />
      </Field>
      <Field label="Company">
        <Input value={entry.company} onChange={(e) => change({ company: e.target.value })} />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Sent through">
          <Select value={entry.source} onChange={(e) => change({ source: e.target.value })}>
            {MANUAL_SOURCES.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </Select>
        </Field>
        <Field label="Applied on">
          <Input type="date" max={toDateInput(now)} value={entry.appliedOn} onChange={(e) => change({ appliedOn: e.target.value })} />
        </Field>
      </div>
      <Field label="Link to the job" hint="Optional">
        <Input type="url" value={entry.link} onChange={(e) => change({ link: e.target.value })} />
      </Field>
      {twin ? <Alert variant="warning">You already have this role at this company, applied on {shortDate(twin.appliedOn, now)}.</Alert> : null}
      {error ? (
        <p role="alert" className="text-needs">
          {error}
        </p>
      ) : null}
    </form>
  );
}
