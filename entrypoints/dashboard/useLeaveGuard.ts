// A page's side of lib/leaveGuard.ts. `guard` is null while there is nothing to lose.
import { useEffect, useLayoutEffect, useRef } from 'react';
import { leaveGuard, type LeaveGuard } from '@/lib/leaveGuard';

export function useLeaveGuard(guard: LeaveGuard | null): void {
  const latest = useRef(guard);
  useLayoutEffect(() => {
    latest.current = guard;
  });
  useEffect(() => leaveGuard.set(() => latest.current), []);
}
