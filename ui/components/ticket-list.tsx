import { ChevronRight } from 'lucide-react';
import { PendingRow, TicketRow } from '@/components/ticket-row';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import type { Group, TicketGroup, TicketView } from '@/lib/ticket-view';

export function TicketList({ groups, collapsed, selected, onToggle, onOpen, engineName, hintFor, appId, checkpointFor, onOpenSettings }: {
  groups: TicketGroup[];
  collapsed: ReadonlySet<Group>;
  selected: number | null;
  onToggle: (group: Group) => void;
  onOpen: (number: number) => void;
  engineName: (view: TicketView) => string;
  hintFor: (view: TicketView) => string;
  appId: string;
  checkpointFor: (view: TicketView) => string | undefined;
  onOpenSettings: () => void;
}) {
  return groups.map((group) => (
    <Collapsible key={group.id} open={!collapsed.has(group.id)} onOpenChange={() => onToggle(group.id)}>
      <CollapsibleTrigger asChild>
        <Button variant="ghost" data-row={group.id} className="group/header h-9 w-full justify-start gap-2 rounded-none border-b-border bg-card px-4 focus-visible:ring-inset">
          <ChevronRight className="size-3.5 text-muted-foreground transition-transform group-data-[state=open]/header:rotate-90" />
          {group.title}
          <span className="text-xs text-muted-foreground">{group.rows.length + group.pending.length}</span>
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent>
        {group.pending.map((p) => <PendingRow key={p.id} title={p.title} step={p.step} />)}
        {group.rows.map((view) => (
          <TicketRow
            key={view.number}
            view={view}
            appId={appId}
            checkpointHead={checkpointFor(view)}
            onOpenSettings={onOpenSettings}
            engine={engineName(view)}
            hint={hintFor(view)}
            selected={view.number === selected}
            onOpen={() => onOpen(view.number)}
          />
        ))}
      </CollapsibleContent>
    </Collapsible>
  ));
}
