// "Deleted … Undo" at the bottom of the dashboard, for a few seconds after a delete, on every page.
import { useSyncExternalStore } from 'react';
import { Undo2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { undoStore } from '@/lib/undo';

export function UndoBar() {
  const state = useSyncExternalStore(undoStore.subscribe, undoStore.get);
  return (
    // The live region is always there, so screen readers announce what appears in it.
    <div role="status" className="pointer-events-none fixed inset-x-0 bottom-4 z-50 flex justify-center px-4">
      {state ? (
        <div
          className="pointer-events-auto flex max-w-lg items-center gap-3 rounded-md border bg-background px-3 py-2 text-sm shadow-lg"
          onMouseEnter={undoStore.hold}
          onMouseLeave={undoStore.release}
          onFocus={undoStore.hold}
          onBlur={undoStore.release}
        >
          <span className="min-w-0 truncate">Deleted {state.labels.length === 1 ? state.labels[0] : `${state.labels.length} items`}.</span>
          <Button size="sm" variant="outline" onClick={() => void undoStore.undo()}>
            <Undo2 /> Undo
          </Button>
        </div>
      ) : null}
    </div>
  );
}
