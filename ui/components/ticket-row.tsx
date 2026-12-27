import { StatusIcon } from '@/components/status-icon';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { TicketView } from '@/lib/ticket-view';
import { cn } from '@/lib/utils';

const ROW = 'flex h-9 w-full min-w-0 items-center gap-2 rounded-none px-4 text-left';

export function TicketRow({ view, engine, hint, selected, onOpen }: {
  view: TicketView;
  engine: string;
  hint: string;
  selected: boolean;
  onOpen: () => void;
}) {
  return (
    <Tooltip delayDuration={600}>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          data-row={view.number}
          aria-current={selected || undefined}
          onClick={onOpen}
          className={cn(ROW, 'justify-start font-normal focus-visible:ring-inset', selected && 'bg-accent hover:bg-accent')}
        >
          <StatusIcon icon={view.icon} tone={view.tone} label={view.status} />
          <span className="w-9 shrink-0 font-mono text-xs text-muted-foreground">#{view.number}</span>
          <span className="max-w-[65%] shrink-0 truncate font-medium">{view.title}</span>
          <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{view.reason}</span>
          {view.size && <Badge variant="outline" className="text-muted-foreground">{view.size}</Badge>}
          <span className="max-w-24 shrink-0 truncate text-xs text-muted-foreground">{engine}</span>
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" align="end">{hint}</TooltipContent>
    </Tooltip>
  );
}

export function PendingRow({ title, step }: { title: string; step: string }) {
  return (
    <div className={ROW}>
      <StatusIcon icon="pending" tone="working" label="Filing" />
      <span className="w-9 shrink-0 font-mono text-xs text-muted-foreground">New</span>
      <span className="max-w-[65%] shrink-0 truncate font-medium">{title}</span>
      <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{step}</span>
    </div>
  );
}
