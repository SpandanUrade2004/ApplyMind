// Dashboard (section 13): left nav + hash routing (#/tracker, or #/tracker/<id> for one application). Reads/writes Dexie directly.
import { lazy, Suspense, useEffect, useRef, useState, type ComponentType } from 'react';
import {
  BarChart3,
  BookOpenText,
  FileText,
  House,
  KanbanSquare,
  ScrollText,
  Settings as SettingsIcon,
  UserRound,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Loading } from '@/components/ui/feedback';
import { UndoBar } from '@/components/UndoBar';
import { Wordmark } from '@/components/Wordmark';
import { leaveGuard, type LeaveGuard } from '@/lib/leaveGuard';
import { cn } from '@/lib/utils';
import { QuickSearch } from './QuickSearch';
import { HomePage } from './pages/HomePage';
import { ProfilePage } from './pages/ProfilePage';
import { RequestLogPage } from './pages/RequestLogPage';
import { AnswerBankPage } from './pages/AnswerBankPage';
import { ResumesPage } from './pages/ResumesPage';
import { SettingsPage } from './pages/SettingsPage';
import { TrackerPage } from './pages/TrackerPage';

// The chart library is only loaded with this page.
const InsightsPage = lazy(() => import('./pages/InsightsPage').then((m) => ({ default: m.InsightsPage })));

type RouteId = 'home' | 'tracker' | 'answers' | 'profile' | 'resumes' | 'insights' | 'sent' | 'settings';

const NAV: Array<{ id: RouteId; label: string; icon: ComponentType<{ className?: string }>; page: ComponentType<{ itemId?: string }> }> = [
  { id: 'home', label: 'Home', icon: House, page: HomePage },
  { id: 'tracker', label: 'Tracker', icon: KanbanSquare, page: TrackerPage },
  { id: 'answers', label: 'Answer bank', icon: BookOpenText, page: AnswerBankPage },
  { id: 'profile', label: 'Profile', icon: UserRound, page: ProfilePage },
  { id: 'resumes', label: 'Resumes', icon: FileText, page: ResumesPage },
  { id: 'insights', label: 'Insights', icon: BarChart3, page: InsightsPage },
  { id: 'sent', label: 'What was sent', icon: ScrollText, page: RequestLogPage },
  { id: 'settings', label: 'Settings', icon: SettingsIcon, page: SettingsPage },
];

interface Place {
  route: RouteId;
  itemId?: string;
}

function readRoute(): Place {
  const [id, itemId] = location.hash.replace(/^#\/?/, '').split('/');
  const route = NAV.find((n) => n.id === id)?.id ?? 'home';
  return { route, ...(itemId ? { itemId: decodeURIComponent(itemId) } : {}) };
}

const hashOf = ({ route, itemId }: Place) => `#/${route}${itemId ? `/${encodeURIComponent(itemId)}` : ''}`;

export default function App() {
  const [{ route, itemId }, setRoute] = useState(readRoute);
  /** Where the user wants to go while a page has unsaved edits. The page stays until they decide. */
  const [leaving, setLeaving] = useState<{ to: Place; guard: LeaveGuard } | null>(null);
  const shownHash = useRef(location.hash);

  function go(to: Place) {
    shownHash.current = location.hash;
    setLeaving(null);
    setRoute(to);
  }
  function stay() {
    history.replaceState(null, '', shownHash.current || '#/');
    setLeaving(null);
  }

  useEffect(() => {
    const onHash = () => {
      const to = readRoute();
      const guard = leaveGuard.get();
      if (guard?.blocks(to) && location.hash !== shownHash.current) setLeaving({ to, guard });
      else go(to);
    };
    const onUnload = (e: BeforeUnloadEvent) => {
      if (leaveGuard.get()) e.preventDefault(); // Chrome asks in its own words
    };
    window.addEventListener('hashchange', onHash);
    window.addEventListener('beforeunload', onUnload);
    return () => {
      window.removeEventListener('hashchange', onHash);
      window.removeEventListener('beforeunload', onUnload);
    };
  }, []);

  const Page = NAV.find((n) => n.id === route)!.page;

  return (
    <div className="flex min-h-screen">
      <nav className="flex w-56 shrink-0 flex-col gap-1 border-r p-3">
        <Wordmark as="div" className="px-2 pb-4 pt-2" />
        <QuickSearch pages={NAV} />
        {NAV.map(({ id, label, icon: Icon }) => (
          <a
            key={id}
            href={`#/${id}`}
            aria-current={route === id ? 'page' : undefined}
            className={cn(
              'flex items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-muted',
              route === id && 'bg-muted font-medium text-primary',
            )}
          >
            <Icon className="size-4" />
            {label}
          </a>
        ))}
      </nav>
      <main className="min-w-0 flex-1 p-8">
        <div className="mx-auto max-w-4xl">
          <Suspense fallback={<Loading />}>
            <Page {...(itemId ? { itemId } : {})} />
          </Suspense>
        </div>
      </main>
      <UndoBar />
      <Dialog
        open={!!leaving}
        onClose={stay}
        title="Leave this page?"
        footer={
          <>
            <Button variant="outline" data-autofocus onClick={stay}>
              Stay
            </Button>
            <Button variant="destructive-quiet" onClick={() => leaving && go(leaving.to)}>
              Leave without saving
            </Button>
            {leaving?.guard.save ? (
              <Button
                onClick={() => {
                  const { to, guard } = leaving;
                  stay();
                  void guard.save!().then((ok) => {
                    if (ok) location.hash = hashOf(to);
                  });
                }}
              >
                Save and leave
              </Button>
            ) : null}
          </>
        }
      >
        {leaving?.guard.what}. If you leave now, those changes are lost.
      </Dialog>
    </div>
  );
}
