// Side panel: the pinned job description, its track, match score, matched skills and skills to learn (section 11).
import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { ClipboardPaste, Loader2, PinOff, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Alert, Badge } from '@/components/ui/card';
import { Select, Textarea } from '@/components/ui/form';
import { TRACKS } from '@/lib/constants';
import { db, getProfile } from '@/lib/db';
import { freshPin, scoreFor } from '@/lib/jdUse';
import { sendMessage, type PinResult } from '@/lib/messages';

export function JdCard({ pinning, onPinResult }: { pinning: boolean; onPinResult: (r: PinResult) => void }) {
  const pin = useLiveQuery(() => db.pinnedJd.get('current'), []);
  const profile = useLiveQuery(() => getProfile(), []);
  const [pasting, setPasting] = useState(false);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const fresh = freshPin(pin, Date.now());
  const match = pin?.extracted && profile ? scoreFor(pin.extracted, profile, pin.track) : undefined;

  const run = async (p: Promise<PinResult>) => {
    setBusy(true);
    const r = await p;
    setBusy(false);
    onPinResult(r);
    return r;
  };

  return (
    <section className="flex flex-col gap-2 rounded-md border p-3 text-sm" aria-label="Job description">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-medium">Job description</h2>
        {pin ? (
          <Button variant="ghost" size="sm" onClick={() => void db.pinnedJd.delete('current')} aria-label="Unpin JD">
            <PinOff /> Unpin
          </Button>
        ) : null}
      </div>

      {pinning || busy ? (
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="size-3 animate-spin" /> Reading the skills it asks for…
        </p>
      ) : null}

      {pin ? (
        <>
          <div>
            <div className="font-medium">{[pin.role, pin.company].filter(Boolean).join(' at ') || 'Pinned job'}</div>
            <div className="text-xs text-muted-foreground">
              {pin.source === 'pasted' ? 'Pasted' : (safeHost(pin.url) ?? 'Pinned')} · {new Date(pin.pinnedAt).toLocaleString()}
              {fresh ? '' : ' · older than 12 hours, not used for new forms'}
            </div>
          </div>
          {pin.analysisError ? (
            <Alert variant="warning">
              {pin.analysisError}
              <Button size="sm" variant="ghost" onClick={() => void run(sendMessage('analyzeJd'))} disabled={busy}>
                <RefreshCw /> Try again
              </Button>
            </Alert>
          ) : null}
          <label className="flex items-center gap-2 text-xs">
            Track
            <Select className="h-8 w-44 text-xs" value={pin.track ?? ''} onChange={(e) => void db.pinnedJd.update('current', { track: e.target.value || undefined })}>
              <option value="">All profile items</option>
              {TRACKS.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </Select>
          </label>
          {match ? (
            <div className="flex flex-col gap-2">
              <div>
                <span className="text-2xl font-semibold">{match.score}</span>
                <span className="text-xs text-muted-foreground"> / 100 match (required skills count double)</span>
              </div>
              {match.matched.length ? (
                <div>
                  <div className="text-xs font-medium">You have</div>
                  <div className="mt-1 flex flex-wrap gap-1">
                    {match.matched.map((k) => (
                      <Badge key={k} className="border-green-300 text-green-800" title={match.matchedAs[k] ? `as ${match.matchedAs[k]}` : undefined}>
                        {k}
                        {match.matchedAs[k] ? ` (${match.matchedAs[k]})` : ''}
                      </Badge>
                    ))}
                  </div>
                </div>
              ) : null}
              {match.missing.length ? (
                <div>
                  <div className="text-xs font-medium">Skills to learn</div>
                  <div className="mt-1 flex flex-wrap gap-1">
                    {match.missing.map((k) => (
                      <Badge key={k}>{k}</Badge>
                    ))}
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">Never added to your resume — only what your profile backs up is used.</p>
                </div>
              ) : null}
            </div>
          ) : null}
          <p className="text-xs text-muted-foreground">Used as context for drafts on forms you fill in the next 12 hours.</p>
        </>
      ) : !pinning && !busy ? (
        <p className="text-xs text-muted-foreground">Pin the job description on the job page, then fill the form — even in another tab.</p>
      ) : null}

      {pasting ? (
        <div className="flex flex-col gap-1">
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
      ) : (
        <Button size="sm" variant="ghost" className="self-start" onClick={() => setPasting(true)}>
          <ClipboardPaste /> Paste JD
        </Button>
      )}
    </section>
  );
}

function safeHost(url: string): string | undefined {
  try {
    return new URL(url).hostname;
  } catch {
    return undefined;
  }
}
