// Job tab: the pinned job description, what it asks for against what the profile has, and how the score was worked out.
import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Check, ClipboardPaste, Loader2, Pin, PinOff, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/card';
import { EmptyState, Loading } from '@/components/ui/feedback';
import { Field, Select, Textarea } from '@/components/ui/form';
import { TRACKS } from '@/lib/constants';
import { db, getProfile } from '@/lib/db';
import { freshPin, scoreFor } from '@/lib/jdUse';
import { trackLabel } from '@/lib/labels';
import { sendMessage, type PinResult } from '@/lib/messages';
import type { KeywordMatch, MatchGroup } from '@/lib/validator';

export function JobTab({ canPin, pinning, onPin, onPinResult }: { canPin: boolean; pinning: boolean; onPin: () => void; onPinResult: (r: PinResult) => void }) {
  const pin = useLiveQuery(() => db.pinnedJd.get('current'), []);
  const profile = useLiveQuery(() => getProfile(), []);
  const [pasting, setPasting] = useState(false);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const match = pin?.extracted && profile ? scoreFor(pin.extracted, profile, pin.track) : undefined;
  const reading = pinning || busy;

  const run = async (p: Promise<PinResult>) => {
    setBusy(true);
    const r = await p;
    setBusy(false);
    onPinResult(r);
    return r;
  };

  const actions = (
    <>
      <Button size="sm" variant={pin ? 'outline' : 'default'} onClick={onPin} disabled={reading || !canPin}>
        {pinning ? <Loader2 className="animate-spin" /> : <Pin />} Pin JD
      </Button>
      <Button size="sm" variant="outline" onClick={() => setPasting(true)} disabled={reading || pasting}>
        <ClipboardPaste /> Paste JD
      </Button>
    </>
  );

  return (
    <section className="flex flex-col gap-4" aria-label="Job description">
      {pin ? (
        <div className="flex flex-col gap-2">
          <div>
            <h2 className="text-base font-semibold">{[pin.role, pin.company].filter(Boolean).join(' at ') || 'Pinned job'}</h2>
            <p className="text-xs text-muted-foreground">
              {pin.source === 'pasted' ? 'Pasted' : (safeHost(pin.url) ?? 'Pinned')} · {new Date(pin.pinnedAt).toLocaleString()}
              {freshPin(pin, Date.now()) ? ' · used for forms you fill in the next 12 hours' : ' · older than 12 hours, not used for new forms'}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {actions}
            <Button variant="ghost" size="sm" onClick={() => void db.pinnedJd.delete('current')} aria-label="Unpin JD">
              <PinOff /> Unpin
            </Button>
          </div>
        </div>
      ) : !pasting && !reading ? (
        <EmptyState title="No job pinned" action={actions}>
          Pin the job description on the job page, then fill the form, even in another tab. You see how your skills match, and drafts fit the job.
        </EmptyState>
      ) : null}

      {reading ? <Loading className="text-xs">Reading the skills it asks for…</Loading> : null}

      {pasting ? (
        <div className="flex flex-col gap-2">
          <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={6} placeholder="Paste the job description" aria-label="Job description text" />
          <div className="flex gap-2">
            <Button
              size="sm"
              disabled={busy || text.trim().length < 80}
              onClick={() =>
                void run(sendMessage('pinJdText', { text })).then((r) => {
                  if (r.ok) {
                    setPasting(false);
                    setText('');
                  }
                })
              }
            >
              Pin this text
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setPasting(false)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : null}

      {pin?.analysisError ? (
        <Alert variant="warning">
          <p>{pin.analysisError}</p>
          <Button size="sm" variant="outline" className="mt-2" onClick={() => void run(sendMessage('analyzeJd'))} disabled={busy}>
            <RefreshCw /> Try again
          </Button>
        </Alert>
      ) : null}

      {pin ? (
        <Field label="Track" hint="Only profile items for this track are compared and used on the resume.">
          <Select value={pin.track ?? ''} onChange={(e) => void db.pinnedJd.update('current', { track: e.target.value || undefined })}>
            <option value="">All profile items</option>
            {TRACKS.map((t) => (
              <option key={t} value={t}>
                {trackLabel(t)}
              </option>
            ))}
          </Select>
        </Field>
      ) : null}

      {match ? <Match match={match} /> : null}
    </section>
  );
}

const GROUP_TITLE: Record<MatchGroup['kind'], string> = { required: 'Required', nice: 'Nice to have', keywords: 'Also mentioned' };

function Match({ match }: { match: KeywordMatch }) {
  const counted = match.groups.filter((g) => g.points);
  const size = (g: MatchGroup) => g.matched.length + g.missing.length;
  const got = counted.reduce((n, g) => n + g.points * g.matched.length, 0);
  const max = counted.reduce((n, g) => n + g.points * size(g), 0);
  return (
    <>
      <p>
        <span className="text-3xl font-semibold">{match.score}</span>
        <span className="text-muted-foreground"> / 100 match</span>
      </p>
      {match.groups.map((g) => (
        <div key={g.kind} className="border-t pt-3">
          <h3 className="font-medium">
            {GROUP_TITLE[g.kind]}{' '}
            <span className="font-normal text-muted-foreground">
              ({g.matched.length} of {size(g)})
            </span>
          </h3>
          <dl className="mt-1 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
            {g.matched.length ? (
              <>
                <dt className="text-xs leading-5 text-filled">You have</dt>
                <dd>
                  <ul>
                    {g.matched.map((k) => (
                      <li key={k} className="flex gap-1.5">
                        <Check aria-hidden className="mt-0.5 size-4 shrink-0 text-filled" />
                        <span className="min-w-0">
                          {k}
                          {match.matchedAs[k] ? <span className="text-muted-foreground"> (your {match.matchedAs[k]})</span> : null}
                        </span>
                      </li>
                    ))}
                  </ul>
                </dd>
              </>
            ) : null}
            {g.missing.length ? (
              <>
                <dt className="text-xs leading-5 text-needs">Missing</dt>
                <dd>{g.missing.join(', ')}</dd>
              </>
            ) : null}
          </dl>
        </div>
      ))}
      <details className="border-t pt-3">
        <summary className="cursor-pointer font-medium">How the score was worked out</summary>
        {max ? (
          <ul className="mt-1 text-muted-foreground">
            {counted.map((g) => (
              <li key={g.kind}>
                {GROUP_TITLE[g.kind]}: {g.matched.length} of {size(g)} × {g.points} {g.points === 1 ? 'point' : 'points'} = {g.points * g.matched.length} of {g.points * size(g)}
              </li>
            ))}
            <li>
              Total: {got} of {max} points = {match.score}
            </li>
          </ul>
        ) : (
          <p className="mt-1 text-muted-foreground">This job description names no skills, so there is nothing to compare.</p>
        )}
      </details>
      {match.missing.length ? <p className="text-xs text-muted-foreground">Missing skills are never added to your resume. Only what your profile backs up is used.</p> : null}
    </>
  );
}

function safeHost(url: string): string | undefined {
  try {
    return new URL(url).hostname;
  } catch {
    return undefined;
  }
}
