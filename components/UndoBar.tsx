// "Deleted … Undo" at the bottom of the dashboard, for a few seconds after a delete, on every page.
import { useSyncExternalStore } from 'react';
import { Undo2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Toast } from '@/components/ui/feedback';
import { undoStore } from '@/lib/undo';

export function UndoBar() {
  const state = useSyncExternalStore(undoStore.subscribe, undoStore.get);
  return (
    <Toast onMouseEnter={undoStore.hold} onMouseLeave={undoStore.release} onFocus={undoStore.hold} onBlur={undoStore.release}>
      {state ? (
        <>
          <span className="min-w-0 truncate">Deleted {state.labels.length === 1 ? state.labels[0] : `${state.labels.length} items`}.</span>
          <Button size="sm" variant="outline" onClick={() => void undoStore.undo()}>
            <Undo2 /> Undo
          </Button>
        </>
      ) : null}
    </Toast>
  );
}
