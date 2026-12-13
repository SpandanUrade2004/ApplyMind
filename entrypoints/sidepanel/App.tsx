// Side panel (section 8.7). Week 1: shell only. Fill / review / tailoring land in weeks 2–8.
import { browser } from 'wxt/browser';
import { LayoutDashboard, Pin, RotateCcw, Save, Wand2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/card';
import { APP_NAME } from '@/lib/constants';

export default function App() {
  return (
    <div className="flex min-h-screen flex-col gap-4 p-4">
      <header className="flex items-center justify-between">
        <h1 className="text-lg font-semibold">{APP_NAME}</h1>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => void browser.tabs.create({ url: browser.runtime.getURL('/dashboard.html') })}
        >
          <LayoutDashboard /> Dashboard
        </Button>
      </header>

      <Alert>Status: idle. Autofill arrives in week 2.</Alert>

      <div className="grid grid-cols-2 gap-2">
        <Button disabled>
          <Wand2 /> Fill
        </Button>
        <Button variant="outline" disabled>
          <RotateCcw /> Revert all
        </Button>
        <Button variant="outline" disabled>
          <Save /> Save answers
        </Button>
        <Button variant="outline" disabled>
          <Pin /> Pin JD
        </Button>
      </div>

      <section className="text-sm text-muted-foreground">
        Fields found on this page will be listed here with their value, source and confidence.
      </section>

      <p className="mt-auto text-xs text-muted-foreground">You always click Submit yourself.</p>
    </div>
  );
}
