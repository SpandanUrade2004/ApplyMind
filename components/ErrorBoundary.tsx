// When a screen fails to draw, React removes all of it. This says so and offers a way on, instead of a blank page.
import { Component, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';

export class ErrorBoundary extends Component<{ children: ReactNode }, { error?: Error }> {
  override state: { error?: Error } = {};
  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }
  override render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div role="alert" className="flex flex-col items-start gap-3 p-4 text-sm">
        <h1 className="text-lg font-semibold">This page stopped working</h1>
        <p className="max-w-prose">Your saved data is not affected. Load the page again to go on.</p>
        <Button onClick={() => location.reload()}>Load again</Button>
        <details className="max-w-full text-xs text-muted-foreground">
          <summary className="cursor-pointer">What went wrong</summary>
          <p className="mt-1 break-words">{error.message}</p>
        </details>
      </div>
    );
  }
}
