// Every shared control on one page, for tests/e2e/controls.spec.ts. Not part of the extension.
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../../assets/tailwind.css';
import { FormStrip } from '@/components/FormStrip';
import { Button } from '@/components/ui/button';
import { Alert, Badge } from '@/components/ui/card';
import { ConfirmDialog, Drawer } from '@/components/ui/dialog';
import { EmptyState, Loading } from '@/components/ui/feedback';
import { Field, Input, Segmented, Select, Switch } from '@/components/ui/form';
import { Menu, Tooltip } from '@/components/ui/popover';
import { Tabs } from '@/components/ui/tabs';

const FIELDS = (['filled', 'filled', 'suggested', 'needs_you', 'skipped'] as const).map((status, i) => ({ id: `f${i}`, label: `Field ${i + 1}`, status }));

function Gallery() {
  const [tab, setTab] = useState<'fill' | 'job' | 'resume'>('fill');
  const [view, setView] = useState<'a' | 'b'>('a');
  const [on, setOn] = useState(false);
  const [dialog, setDialog] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [log, setLog] = useState('nothing yet');
  return (
    <main className="flex max-w-xl flex-col items-start gap-5 p-6">
      <output>{log}</output>
      <FormStrip fields={FIELDS} onSelect={setLog} />
      <FormStrip fields={FIELDS} />
      <Tabs
        className="w-full"
        label="Sections"
        value={tab}
        onChange={setTab}
        items={[
          { id: 'fill', label: 'Fill', content: <p className="py-3">Fill panel</p> },
          { id: 'job', label: 'Job', content: <p className="py-3">Job panel</p> },
          { id: 'resume', label: 'Resume', content: <p className="py-3">Resume panel</p> },
        ]}
      />
      <Segmented label="View" value={view} onChange={setView} options={[{ value: 'a', label: 'First' }, { value: 'b', label: 'Second' }]} />
      <Switch label="Assist" checked={on} onChange={(e) => setOn(e.target.checked)} />
      <Field label="City" hint="Where you live">
        <Input defaultValue="Pune" />
      </Field>
      <Field label="Mode">
        <Select>
          <option>Remote</option>
        </Select>
      </Field>
      <div className="flex gap-2">
        <Button onClick={() => setDialog(true)}>Ask first</Button>
        <Button variant="outline" onClick={() => setDrawer(true)}>
          Details
        </Button>
        <Menu label="More" items={[{ label: 'Copy', onSelect: () => setLog('copied') }, { label: 'Off', disabled: true, onSelect: () => setLog('off') }, { label: 'Delete', destructive: true, onSelect: () => setLog('deleted') }]}>
          …
        </Menu>
        <Tooltip text="Puts every field back">
          <Button variant="ghost">Revert</Button>
        </Tooltip>
      </div>
      <div className="flex gap-2">
        {(['plain', 'ink', 'filled', 'check', 'needs', 'quiet'] as const).map((t) => (
          <Badge key={t} tone={t}>
            {t}
          </Badge>
        ))}
      </div>
      {(['info', 'warning', 'error', 'success'] as const).map((v) => (
        <Alert key={v} variant={v}>
          This is {v}.
        </Alert>
      ))}
      <Loading />
      <EmptyState title="Nothing here">Add something first.</EmptyState>
      <ConfirmDialog open={dialog} onClose={() => setDialog(false)} onConfirm={() => setLog('confirmed')} title="Delete it?" confirmLabel="Delete it">
        This cannot be undone.
      </ConfirmDialog>
      <Drawer open={drawer} onClose={() => setDrawer(false)} title="One row">
        Details go here.
      </Drawer>
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<Gallery />);
