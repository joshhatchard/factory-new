import { TicketActions } from '@/components/ticket-actions';
import { TicketReference } from '@/components/ticket-reference';
import { StatusIcon } from '@/components/status-icon';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { TicketView } from '@/lib/ticket-view';
import { cn } from '@/lib/utils';

const ROW = 'flex h-9 w-full min-w-0 items-center gap-2 rounded-none px-4 text-left';

export function TicketRow({ view, engine, hint, selected, onOpen, appId, checkpointHead, onOpenSettings }: {
  view: TicketView;
  engine: string;
  hint: string;
  selected: boolean;
  onOpen: () => void;
  appId: string;
  checkpointHead?: string;
  onOpenSettings: () => void;
}) {
  return (
    <div className={cn('flex min-w-0 items-start gap-2 px-4 py-2', selected && 'bg-accent')}>
      <span className="mt-1"><StatusIcon icon={view.icon} tone={view.tone} label={view.status} /></span>
      <div className="min-w-0 flex-1">
        <TicketReference view={view} />
        <Tooltip delayDuration={600}>
          <TooltipTrigger asChild>
            <button type="button" data-row={view.number} aria-current={selected || undefined} onClick={onOpen}
              className="block max-w-full truncate text-left font-medium hover:underline focus-visible:underline">
              {view.title}
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom" align="start">{hint}</TooltipContent>
        </Tooltip>
        <p className="break-words text-xs text-muted-foreground">{view.summary}</p>
        {view.waiting && <p className="break-words text-xs text-muted-foreground">{view.detail}</p>}
        <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {view.size && <Badge variant="outline" className="text-muted-foreground">{view.size}</Badge>}
          <span>{engine}</span>
        </div>
        {(view.actions.length > 0 || !view.waiting) && (
          <div className="mt-2">
            {view.actions.length
              ? <TicketActions view={view} appId={appId} checkpointHead={checkpointHead} onOpenSettings={onOpenSettings} primaryOnly />
              : <Button size="sm" onClick={onOpen}>View ticket</Button>}
          </div>
        )}
      </div>
    </div>
  );
}

export function PendingRow({ title, step }: { title: string; step: string }) {
  return (
    <div className={ROW}>
      <StatusIcon icon="pending" tone="working" label="Filing" />
      <span className="w-9 shrink-0 font-mono text-xs text-muted-foreground">New</span>
      <span className="max-w-[55%] min-w-0 truncate font-medium">{title}</span>
      <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{step}</span>
    </div>
  );
}
