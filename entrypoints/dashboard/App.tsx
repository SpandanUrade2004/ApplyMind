// Dashboard (section 13): left nav + hash routing. Reads/writes Dexie directly.
import { lazy, Suspense, useEffect, useState, type ComponentType } from 'react';
import {
  BarChart3,
  BookOpenText,
  FileText,
  KanbanSquare,
  ScrollText,
  Settings as SettingsIcon,
  UserRound,
} from 'lucide-react';
import { Loading } from '@/components/ui/feedback';
import { UndoBar } from '@/components/UndoBar';
import { Wordmark } from '@/components/Wordmark';
import { cn } from '@/lib/utils';
import { ProfilePage } from './pages/ProfilePage';
import { RequestLogPage } from './pages/RequestLogPage';
import { AnswerBankPage } from './pages/AnswerBankPage';
import { ResumesPage } from './pages/ResumesPage';
import { SettingsPage } from './pages/SettingsPage';
import { TrackerPage } from './pages/TrackerPage';

// The chart library is only loaded with this page.
const InsightsPage = lazy(() => import('./pages/InsightsPage').then((m) => ({ default: m.InsightsPage })));

type Route = 'tracker' | 'answers' | 'profile' | 'resumes' | 'insights' | 'sent' | 'settings';

const NAV: Array<{ id: Route; label: string; icon: ComponentType<{ className?: string }>; page: ComponentType }> = [
  { id: 'tracker', label: 'Tracker', icon: KanbanSquare, page: TrackerPage },
  { id: 'answers', label: 'Answer bank', icon: BookOpenText, page: AnswerBankPage },
  { id: 'profile', label: 'Profile', icon: UserRound, page: ProfilePage },
  { id: 'resumes', label: 'Resumes', icon: FileText, page: ResumesPage },
  { id: 'insights', label: 'Insights', icon: BarChart3, page: InsightsPage },
  { id: 'sent', label: 'What was sent', icon: ScrollText, page: RequestLogPage },
  { id: 'settings', label: 'Settings', icon: SettingsIcon, page: SettingsPage },
];

function readRoute(): Route {
  const id = location.hash.replace(/^#\/?/, '') as Route;
  return NAV.some((n) => n.id === id) ? id : 'profile';
}

export default function App() {
  const [route, setRoute] = useState<Route>(readRoute);

  useEffect(() => {
    const onHash = () => setRoute(readRoute());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const Page = NAV.find((n) => n.id === route)!.page;

  return (
    <div className="flex min-h-screen">
      <nav className="flex w-56 shrink-0 flex-col gap-1 border-r p-3">
        <Wordmark as="div" className="px-2 pb-5 pt-2" />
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
            <Page />
          </Suspense>
        </div>
      </main>
      <UndoBar />
    </div>
  );
}
