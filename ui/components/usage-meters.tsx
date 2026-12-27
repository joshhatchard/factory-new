import { ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import type { UsageSummary } from '@/lib/ticket-view';

export const count = (n: number | null) => (n === null ? 'Unknown' : n.toLocaleString('en-US'));

function Meter({ label, used, limit }: { label: string; used: number | null; limit: number }) {
  const share = used !== null && limit > 0 ? Math.min(1, used / limit) : 0;
  return (
    <div className="flex flex-col gap-1">
      <div className="flex justify-between gap-2 text-xs">
        <span className="text-muted-foreground">{label}</span>
        <span className="tabular-nums">{count(used)} of {limit > 0 ? count(limit) : 'no limit'}</span>
      </div>
      <div
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={limit || undefined}
        aria-valuenow={used ?? undefined}
        aria-valuetext={used === null ? 'Unknown' : undefined}
        className="h-1 overflow-hidden rounded-full bg-accent"
      >
        <div className="h-full bg-muted-foreground" style={{ width: `${share * 100}%` }} />
      </div>
    </div>
  );
}

export function UsageMeters({ usage, note }: { usage: UsageSummary; note?: string }) {
  return (
    <section className="flex flex-col gap-2" aria-label="Usage">
      <Meter label="AI calls" used={usage.calls.used} limit={usage.calls.limit} />
      <Meter label="Output tokens" used={usage.output.used} limit={usage.output.limit} />
      <Collapsible>
        <CollapsibleTrigger asChild>
          <Button variant="ghost" size="xs" className="group/more -ml-2 text-muted-foreground">
            <ChevronRight className="transition-transform group-data-[state=open]/more:rotate-90" />
            More usage
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 pt-1 text-xs tabular-nums">
            <dt className="text-muted-foreground">Input tokens</dt><dd>{count(usage.input)}</dd>
            <dt className="text-muted-foreground">Cached tokens</dt><dd>{count(usage.cached)}</dd>
            <dt className="text-muted-foreground">Repair retries</dt><dd>{count(usage.retries)}</dd>
          </dl>
          {note && <p className="pt-2 text-xs text-muted-foreground">{note}</p>}
        </CollapsibleContent>
      </Collapsible>
    </section>
  );
}
