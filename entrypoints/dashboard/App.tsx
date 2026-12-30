// Dashboard (section 13): left nav + hash routing (#/tracker, or #/tracker/<id> for one application). Reads/writes Dexie directly.
import { lazy, Suspense, useEffect, useRef, useState, type ComponentType } from 'react';
import {
  BarChart3,
  BookOpenText,
  FileText,
  House,
  KanbanSquare,
  Menu as MenuIcon,
  ScrollText,
  Settings as SettingsIcon,
  UserRound,
} from 'lucide-react';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Loading } from '@/components/ui/feedback';
import { Menu } from '@/components/ui/popover';
import { UndoBar } from '@/components/UndoBar';
import { Wordmark } from '@/components/Wordmark';
import { APP_NAME } from '@/lib/constants';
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

  const { page: Page, label } = NAV.find((n) => n.id === route)!;
  const main = useRef<HTMLElement>(null);
  useEffect(() => {
    document.title = `${label} – ${APP_NAME}`;
  }, [label]);

  return (
    <div className="flex min-h-screen flex-col md:flex-row">
      {/* Not a link: the part of the address after # is the page. */}
      <button type="button" onClick={() => main.current?.focus()} className="sr-only rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50">
        Skip to the page
      </button>
      {/* A side list, or in a small window (also at 200% zoom) one bar on top with the pages in a menu. */}
      <header className="flex shrink-0 items-center gap-2 border-b px-4 py-2 md:w-56 md:flex-col md:items-stretch md:gap-1 md:border-b-0 md:border-r md:p-3">
        <Wordmark as="div" className="mr-auto md:mr-0 md:px-2 md:pb-4 md:pt-2" />
        <QuickSearch pages={NAV} />
        <Menu
          label="Pages"
          className="md:hidden"
          items={NAV.map(({ id, label, icon: Icon }) => ({ label, icon: <Icon />, current: route === id, onSelect: () => void (location.hash = `#/${id}`) }))}
        >
          <MenuIcon />
        </Menu>
        <nav aria-label="Pages" className="hidden flex-col gap-1 md:flex">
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
      </header>
      <main ref={main} tabIndex={-1} className="min-w-0 flex-1 p-4 focus-visible:outline-none md:p-8">
        <div className="mx-auto max-w-4xl">
          <Suspense fallback={<Loading />}>
            {/* Another page works on when one of them fails. */}
            <ErrorBoundary key={route}>
              <Page {...(itemId ? { itemId } : {})} />
            </ErrorBoundary>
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
