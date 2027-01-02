// The running app's own output. Follows new lines only when already at the end.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { errorText, toastError } from '@/lib/calls';
import { factory } from '@/lib/factory';
import type { LogEntry } from '@/lib/types';
import { cn } from '@/lib/utils';

// The same cap the main process keeps.
const MAX_LINES = 1000;

const KIND = {
  app: 'border-transparent text-secondary-foreground',
  factory: 'border-working font-medium text-foreground',
  install: 'border-transparent text-muted-foreground',
};

type Line = LogEntry & { id: number };

function useAppLog(appId: string): Line[] {
  const [lines, setLines] = useState<Line[]>([]);
  useEffect(() => {
    let id = 0;
    let live = true;
    const number = (entry: LogEntry) => ({ ...entry, id: id++ });
    const stop = factory().onLog((payload) => {
      if (payload.id === appId) setLines((all) => [...all, number(payload.entry)].slice(-MAX_LINES));
    });
    // The snapshot already holds any line that arrived before it did.
    factory().logs(appId).then(
      (all) => live && setLines(all.slice(-MAX_LINES).map(number)),
      (err) => toastError(errorText(err)),
    );
    return () => {
      live = false;
      stop();
    };
  }, [appId]);
  return lines;
}

export function AppLog({ appId }: { appId: string }) {
  const lines = useAppLog(appId);
  const box = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  useLayoutEffect(() => {
    if (box.current && atBottom.current) box.current.scrollTop = box.current.scrollHeight;
  }, [lines]);
  return (
    <div
      ref={box}
      role="log"
      aria-label="App log"
      aria-live="off"
      tabIndex={0}
      onScroll={(e) => {
        const el = e.currentTarget;
        atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
      }}
      className="min-h-32 flex-1 overflow-x-hidden overflow-y-auto border-t py-2 font-mono text-xs break-all whitespace-pre-wrap select-text focus-visible:-outline-offset-2"
    >
      {lines.length === 0 && <p className="px-4 text-muted-foreground">No output yet. Start the app to see it here.</p>}
      {lines.map((line) => (
        <div key={line.id} className={cn('border-l-2 px-3.5', KIND[line.kind || 'app'])}>{line.line}</div>
      ))}
    </div>
  );
}
