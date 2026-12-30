// Pages of a stored PDF, drawn once they come into view. The PDF code is only loaded then.
import { useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/utils';

export function PdfPages({ blob, width, most, className }: { blob: Blob; width: number; most?: number; className?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<'waiting' | 'drawn' | 'failed'>('waiting');

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    let current = true;
    const draw = () =>
      import('@/lib/pdfPreview')
        .then((m) => m.drawPdf(blob, width, most))
        .then((pages) => {
          if (!current) return;
          el.replaceChildren(...pages);
          setState('drawn');
        })
        .catch(() => current && setState('failed'));
    const seen = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      seen.disconnect();
      void draw();
    });
    seen.observe(el);
    return () => {
      current = false;
      seen.disconnect();
    };
  }, [blob, width, most]);

  return (
    <div className={cn('relative', className)}>
      <div ref={box} className="flex flex-col gap-3 [&>canvas]:h-auto [&>canvas]:w-full [&>canvas]:border" />
      {/* The size of a page (A4), so nothing jumps when it is drawn. */}
      {state === 'drawn' ? null : <div className="flex aspect-[210/297] items-center justify-center border bg-muted p-2 text-center text-xs text-muted-foreground">{state === 'failed' ? 'No preview' : ''}</div>}
    </div>
  );
}
