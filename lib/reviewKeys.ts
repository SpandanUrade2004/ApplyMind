// Keyboard shortcuts of the one-by-one review: Enter accepts, E edits, arrows move. Pure; unit-tested.
export type ReviewAction = 'accept' | 'edit' | 'next' | 'previous';

/** Whatever has the focus here uses these keys itself, so the shortcuts stay out of its way. */
const OWN_KEYS = 'input, textarea, select, button, a[href], summary, [contenteditable]:not([contenteditable="false"]), [role="tab"], [role="menuitem"]';

const KEYS: Record<string, ReviewAction> = { Enter: 'accept', e: 'edit', E: 'edit', ArrowRight: 'next', ArrowDown: 'next', ArrowLeft: 'previous', ArrowUp: 'previous' };

/** What a key press means for the review; undefined = nothing, leave it alone. */
export function reviewAction(e: KeyboardEvent): ReviewAction | undefined {
  if (e.defaultPrevented || e.isComposing) return undefined;
  const target = e.target instanceof Element ? e.target : null;
  // In a written answer Enter is a new line; Cmd or Ctrl with it accepts.
  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) return !e.repeat && !e.altKey && !e.shiftKey && target?.matches('textarea[data-draft]') ? 'accept' : undefined;
  if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || target?.closest(OWN_KEYS)) return undefined;
  const action = KEYS[e.key];
  // Holding Enter down must not accept one answer after another.
  return e.repeat && (action === 'accept' || action === 'edit') ? undefined : action;
}
