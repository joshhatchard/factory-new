import { useLayoutEffect, useRef } from 'react';
import { ExternalLink, X } from 'lucide-react';
import { EngineSelect } from '@/components/engine-select';
import { Markdown } from '@/components/markdown';
import { StatusIcon } from '@/components/status-icon';
import { TicketActions } from '@/components/ticket-actions';
import { TicketReference } from '@/components/ticket-reference';
import { TicketTimeline } from '@/components/ticket-timeline';
import { TicketBody } from '@/components/ticket-body';
import { UsageMeters } from '@/components/usage-meters';
import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import { useCall } from '@/lib/calls';
import { factory } from '@/lib/factory';
import type { TicketView, Tone, UsageSummary } from '@/lib/ticket-view';
import type { Engine, Memory, Ticket } from '@/lib/types';
import { cn } from '@/lib/utils';

const NOTICE: Record<Tone, string> = {
  attention: 'border-attention/30 bg-attention/5',
  working: 'border-working/30 bg-working/5',
  done: 'border-done/30 bg-done/5',
  failed: 'border-failed/30 bg-failed/5',
  neutral: 'bg-muted',
};

export function TicketPanel({ view, ticket, appId, engines, memory, usage, onClose, onOpenSettings }: {
  view: TicketView;
  ticket: Ticket;
  appId: string;
  engines: Engine[];
  memory?: Memory;
  usage: UsageSummary;
  onClose: () => void;
  onOpenSettings: () => void;
}) {
  const [settingEngine, setEngine] = useCall(`engine:${appId}#${view.number}`);
  // A button that disappears or disables after use must not drop focus.
  const panel = useRef<HTMLElement>(null);
  const focused = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const last = focused.current;
    if (last && document.activeElement === document.body && (!last.isConnected || last.matches(':disabled'))) panel.current?.focus();
  });
  const note = [
    memory?.outcome === 'merged' && 'This fix was merged.',
    memory?.brainRefreshDeferred && 'The project map update is waiting.',
  ].filter(Boolean).join(' ');

  return (
    <aside
      ref={panel}
      data-panel
      tabIndex={-1}
      onFocus={(e) => { focused.current = e.target; }}
      aria-label={`Ticket #${view.number}`}
      className="flex w-[420px] shrink-0 flex-col border-l bg-card max-[1099px]:absolute max-[1099px]:inset-y-0 max-[1099px]:right-0 max-[1099px]:z-10 max-[1099px]:shadow-2xl"
    >
      <header className="drag flex items-center gap-2 border-b py-2 pr-2 pl-4">
        <StatusIcon icon={view.icon} tone={view.tone} label={view.status} />
        <TicketReference view={view} />
        <span className="flex-1 text-xs text-muted-foreground">{view.status}</span>
        <Button variant="ghost" size="sm" onClick={() => factory().openUrl(ticket.url)}>
          <ExternalLink />GitHub
        </Button>
        <Button variant="ghost" size="icon-sm" aria-label="Close panel" onClick={onClose}><X /></Button>
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-x-hidden overflow-y-auto p-4">
        <h2 className="text-lg font-semibold break-words select-text">{view.title}</h2>
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <EngineSelect
            value={ticket.engine}
            engines={engines}
            disabled={settingEngine || ticket.closed}
            onChange={(engineId) => setEngine(() => factory().invoke('tickets:engine', appId, view.number, engineId))}
          />
          {view.size && <span>Size: {view.size}</span>}
        </div>

        <section aria-label={view.waiting ? 'Why am I waiting?' : "What's happening"} className={cn('flex flex-col gap-2 rounded-xl border p-3', NOTICE[view.tone])}>
          <div>
            {view.waiting && <h3 className="text-xs text-muted-foreground">Why am I waiting?</h3>}
            <p className="font-semibold">{view.headline}</p>
            <p className="break-words text-secondary-foreground">{view.detail}</p>
          </div>
          {view.actions.length
            ? <TicketActions view={view} appId={appId} checkpointHead={memory?.checkpointHead} onOpenSettings={onOpenSettings} />
            : !view.waiting && <Button size="sm" className="self-start" onClick={() => factory().openUrl(ticket.url)}>Open issue</Button>}
        </section>

        <TicketTimeline memory={memory} workerLive={!!view.liveEngine && !memory?.cancelRequested && !ticket.closed} appId={appId} number={view.number} closed={ticket.closed} />

        {view.notes && (
          <section className="flex flex-col gap-2" aria-label={view.notesTitle}>
            <h3 className="text-xs font-medium text-muted-foreground">{view.notesTitle}</h3>
            <Markdown text={view.notes} />
          </section>
        )}
        <Separator />
        <UsageMeters usage={usage} note={note} />
        <Separator />
        <TicketBody view={view} appId={appId} body={ticket.body} />
      </div>
    </aside>
  );
}
