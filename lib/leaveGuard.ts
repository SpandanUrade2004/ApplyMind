// Unsaved edits in the dashboard: a page registers a guard while it has some, and App asks before leaving.
export interface Route {
  route: string;
  itemId?: string;
}

export interface LeaveGuard {
  /** What would be lost: "You have not saved your profile". */
  what: string;
  /** Would going there lose the edits? */
  blocks: (to: Route) => boolean;
  /** Resolves to false when it could not be saved; then the page stays. Left out: there is nothing to save yet. */
  save?: () => Promise<boolean>;
}

let current: (() => LeaveGuard | null) | null = null;

export const leaveGuard = {
  get: (): LeaveGuard | null => current?.() ?? null,
  /** `read` is asked each time, so it always sees the page's latest state. Returns a function that takes it away again. */
  set(read: () => LeaveGuard | null): () => void {
    current = read;
    return () => {
      if (current === read) current = null;
    };
  },
};
