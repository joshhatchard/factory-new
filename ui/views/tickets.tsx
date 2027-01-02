import { CopyDetails } from '@/components/copy-details';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { toastError } from '@/lib/calls';
import { CallButton } from '@/components/call-button';
import { EngineLog } from '@/components/engine-log';
import { TicketList } from '@/components/ticket-list';
import { TicketPanel } from '@/components/ticket-panel';
import { count } from '@/components/usage-meters';
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { factory } from '@/lib/factory';
import { buildList, usageSummary, type Group, type TicketView } from '@/lib/ticket-view';
import type { AppInfo, Engine, FactoryState } from '@/lib/types';
import { useListKeys } from '@/lib/use-list-keys';

type TidyResult = { number: number; ok: boolean; error?: string };

async function tidyAll(appId: string) {
  const results = await factory().invoke<TidyResult[]>('tickets:tidy-all', appId);
  const failed = results.filter((r) => !r.ok);
  if (failed.length) toastError(`Tidied ${results.length - failed.length} of ${results.length}. ${failed.map((f) => `#${f.number}: ${f.error}`).join(' ')}`);
  else toast.success(results.length === 1 ? 'Tidied 1 ticket.' : `Tidied ${results.length} tickets.`);
}

export function TicketsView({ state, app, engines, active, requestedTicket, onOpenSettings }: {
  state: FactoryState;
  app: AppInfo;
  engines: Engine[];
  active: boolean;
  requestedTicket?: { number: number };
  onOpenSettings: () => void;
}) {
  // Selection is remembered for each app.
  const [selection, setSelection] = useState<Record<string, number | null>>({});
  const [collapsed, setCollapsed] = useState<ReadonlySet<Group>>(new Set<Group>(['done']));
  const list = useRef<HTMLDivElement>(null);
  const appId = app.id;
  const selected = selection[appId] ?? null;
  const select = useCallback((number: number | null) => setSelection((all) => ({ ...all, [appId]: number })), [appId]);
  useLayoutEffect(() => {
    if (requestedTicket) select(requestedTicket.number);
  }, [requestedTicket, select]);
  // Closing hands the keyboard back to the row it came from.
  const close = useCallback(() => {
    list.current?.querySelector<HTMLElement>(`[data-row="${selected}"]`)?.focus();
    select(null);
  }, [select, selected]);
  // Enter on the open ticket's row moves into its panel.
  const open = (number: number) => (number === selected ? document.querySelector<HTMLElement>('[data-panel]')?.focus() : select(number));
  useListKeys(list, active, selected, close);

  const data = state.tickets?.[appId];
  const groups = buildList(state, appId);
  const view = groups.flatMap((g) => g.rows).find((v) => v.number === selected);
  const ticket = data?.items.find((t) => t.number === selected);
  const key = `${app.repo}#${selected}`;
  const summary = (number: number) =>
    usageSummary(state.fixer?.usage[`${app.repo}#${number}`], state.fixer?.memory[`${app.repo}#${number}`], state.settings);

  const engineName = (v: TicketView) => v.liveEngine || engines.find((e) => e.id === v.engineId)?.name || v.engineId;
  const hintFor = (v: TicketView) => {
    const { calls, output } = summary(v.number);
    return `AI calls: ${count(calls.used)} of ${count(calls.limit)}. Output tokens: ${count(output.used)}.`;
  };
  const toggle = (group: Group) =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (!next.delete(group)) next.add(group);
      return next;
    });
  const notices = [state.shortcutError, data?.error, !app.repo && 'This app has no GitHub repo. Add one on the App tab to file tickets.'].filter(Boolean);
  const jobs = state.fixer?.jobs || [];

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="drag flex items-center gap-2 border-b px-4 py-2">
          <h1 className="font-semibold">Tickets</h1>
          <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{app.repo}</span>
          <CallButton variant="ghost" callKey={`tidy-all:${appId}`} call={() => tidyAll(appId)} disabled={!app.repo}>Tidy all</CallButton>
          <CallButton variant="ghost" callKey={`refresh:${appId}`} call={() => factory().invoke('tickets:refresh', appId)}>
            <RefreshCw />Refresh
          </CallButton>
        </header>
        {notices.map((notice) => (
          <p key={String(notice)} role="alert" className="border-b border-attention/30 bg-attention/5 px-4 py-2 break-words">{notice}{notice === data?.error && <CopyDetails message={String(notice)} />}{notice === state.shortcutError && <CopyDetails message={String(notice)} />}</p>
        ))}
        <div ref={list} className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto">
          {groups.length ? (
            <TicketList appId={appId} onOpenSettings={onOpenSettings} groups={groups} collapsed={collapsed} selected={selected} onToggle={toggle} onOpen={open} engineName={engineName} hintFor={hintFor} />
          ) : (
            <Empty>
              <EmptyHeader>
                <EmptyTitle>{data ? 'No tickets yet' : 'Loading tickets'}</EmptyTitle>
                <EmptyDescription>Press your feedback shortcut on any screen to file one.</EmptyDescription>
              </EmptyHeader>
            </Empty>
          )}
        </div>
        {(jobs.length > 0 || state.fixer?.lastError) && <EngineLog jobs={jobs} apps={state.apps} log={state.fixer?.log || []} />}
      </div>
      {view && ticket && (
        <TicketPanel
          key={`${appId}#${view.number}`}
          view={view}
          ticket={ticket}
          appId={appId}
          engines={engines}
          memory={state.fixer?.memory[key]}
          usage={summary(view.number)}
          onClose={close}
          onOpenSettings={onOpenSettings}
        />
      )}
    </div>
  );
}
