// What the engines are doing on this Mac, with their recent output.
import { useEffect, useRef, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { factory } from '@/lib/factory';
import type { AppInfo, Job, LogEntry } from '@/lib/types';

const MAX_LINES = 200;

function useEngineLog(snapshot: LogEntry[]) {
  const [lines, setLines] = useState(snapshot);
  // State broadcasts carry the log; lines in between arrive one at a time.
  useEffect(() => setLines(snapshot), [snapshot]);
  useEffect(() => factory().on<LogEntry>('fixer:log', (entry) => setLines((all) => [...all, entry].slice(-MAX_LINES))), []);
  return lines;
}

function Lines({ lines }: { lines: LogEntry[] }) {
  const box = useRef<HTMLPreElement>(null);
  const atBottom = useRef(true);
  useEffect(() => {
    if (box.current && atBottom.current) box.current.scrollTop = box.current.scrollHeight;
  }, [lines]);
  return (
    <pre
      ref={box}
      onScroll={(e) => {
        const el = e.currentTarget;
        atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
      }}
      className="h-40 overflow-auto border-t bg-background px-4 py-2 font-mono text-xs break-all whitespace-pre-wrap text-secondary-foreground select-text"
    >
      {lines.map((l) => l.line).join('\n')}
    </pre>
  );
}

export function EngineLog({ jobs, apps, log }: { jobs: Job[]; apps: AppInfo[]; log: LogEntry[] }) {
  const lines = useEngineLog(log);
  const where = (job: Job) => apps.find((a) => a.id === job.appId)?.name || job.repo;
  return (
    <Collapsible className="border-t bg-card">
      <CollapsibleTrigger asChild>
        <Button variant="ghost" className="group/log h-9 w-full min-w-0 justify-start rounded-none px-4 focus-visible:ring-inset">
          <ChevronRight className="transition-transform group-data-[state=open]/log:rotate-90" />
          Engine log
          <span className="truncate text-xs font-normal text-muted-foreground">
            {jobs.length ? jobs.map((j) => `${j.engine} on #${j.number} in ${where(j)}: ${j.step}`).join('. ') : 'No engine is running'}
          </span>
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent><Lines lines={lines} /></CollapsibleContent>
    </Collapsible>
  );
}
