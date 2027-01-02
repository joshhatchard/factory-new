import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { CallButton } from '@/components/call-button';
import { CopyDetails } from '@/components/copy-details';
import { FactoryReportAction } from '@/components/factory-report-action';
import { Button } from '@/components/ui/button';
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { factory } from '@/lib/factory';
import { diagnoseFactory, type FactoryRoute, type HealthAction } from '@/lib/factory-health';
import type { FactoryState, ModelSummary } from '@/lib/types';

const GROUPS = [
  ['needs', 'Needs you'],
  ['waiting', 'Waiting automatically'],
  ['unknown', 'Unknown'],
  ['healthy', 'Healthy / status'],
] as const;

function NextAction({ action, navigate }: { action?: HealthAction; navigate: (route: FactoryRoute) => void }) {
  if (!action) return null;
  if (action.kind === 'draft-updater') return <FactoryReportAction source={{ kind: 'updater' }} available />;
  if (action.kind === 'pull') {
    return <CallButton variant="outline" callKey={action.url} call={() => factory().openUrl(action.url)}>{action.label}</CallButton>;
  }
  return <Button variant="outline" size="sm" onClick={() => navigate(action.target)}>{action.label}</Button>;
}

const percent = (value: number | null) => value == null ? '–' : `${Math.round(value * 100)}%`;

function ModelSummaryTable({ rows }: { rows?: ModelSummary[] }) {
  if (!rows?.length) return null;
  return (
    <section aria-labelledby="health-models" className="space-y-2">
      <h2 id="health-models" className="text-sm font-semibold">Models</h2>
      <div className="overflow-x-auto rounded-lg border bg-card">
        <table className="w-full text-left text-xs">
          <thead className="text-muted-foreground">
            <tr>{['Model', 'Runs', 'Finished tickets', 'Merged first try', 'Repair rounds', 'Output tokens'].map((name) => <th key={name} className="px-3 py-2 font-medium">{name}</th>)}</tr>
          </thead>
          <tbody className="divide-y">
            {rows.map((row) => (
              <tr key={`${row.engine}:${row.model}`}>
                <td className="px-3 py-2 font-mono">{row.model}</td>
                <td className="px-3 py-2">{row.runs}</td>
                <td className="px-3 py-2">{row.tickets}</td>
                <td className="px-3 py-2">{percent(row.mergedFirstTry)}</td>
                <td className="px-3 py-2">{row.averageRepairs == null ? '–' : row.averageRepairs.toFixed(1)}</td>
                <td className="px-3 py-2">{row.outputTokens.toLocaleString()}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-muted-foreground">A ticket counts for the model that first implemented it, once it merges or Factory stops repairing it.</p>
    </section>
  );
}

export function FactoryHealthView({ state, refresh, navigate }: {
  state: FactoryState;
  refresh: () => Promise<void>;
  navigate: (route: FactoryRoute) => void;
}) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, []);
  const { items, build, installed, checkedAt } = diagnoseFactory(state, Math.max(now, Date.now()));
  const hasAction = items.some((item) => item.group === 'needs');
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="drag flex items-center gap-2 border-b px-4 py-2">
        <h1 className="flex-1 text-lg font-semibold">Factory Health</h1>
        <CallButton variant="ghost" callKey="health:refresh" call={async () => { await refresh(); setNow(Date.now()); }}
          title="Reload the latest Factory snapshot">
          <RefreshCw />Refresh
        </CallButton>
      </header>
      <div className="flex-1 overflow-y-auto select-text">
        <div className="mx-auto flex max-w-3xl flex-col gap-5 p-4">
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <span>{build?.packaged ? 'Installed Factory' : 'Running Factory'} {build?.version ?? 'version unknown'}
              {installed && installed !== build?.version && <span title={installed}> · {installed.slice(0, 12)}</span>}
            </span>
            {checkedAt != null && <span>Updates checked <time dateTime={new Date(checkedAt).toISOString()}>{new Date(checkedAt).toLocaleString()}</time></span>}
          </div>
          {!hasAction && (items.length ? <p className="text-sm font-medium">No action needed right now.</p> : (
            <Empty className="border">
              <EmptyHeader>
                <EmptyTitle>No action needed</EmptyTitle>
                <EmptyDescription>Factory found no eligible update or open ticket work in the latest snapshot.</EmptyDescription>
              </EmptyHeader>
            </Empty>
          ))}
          <ModelSummaryTable rows={state.fixer?.modelSummary} />
          {GROUPS.map(([group, label]) => {
            const rows = items.filter((item) => item.group === group);
            if (!rows.length) return null;
            return (
              <section key={group} aria-labelledby={`health-${group}`} className="space-y-2">
                <h2 id={`health-${group}`} className="text-sm font-semibold">{label}</h2>
                <ul className="divide-y rounded-lg border bg-card">
                  {rows.map(({ id, subject, reason, tried, action, evidence, ticket, pull }) => (
                    <li key={id} className="space-y-1.5 px-3 py-2.5">
                      <div className="flex flex-wrap items-baseline gap-x-3">
                        {ticket
                          ? <button type="button" className="text-left text-sm font-medium hover:underline" onClick={() => navigate(ticket)}>{subject}</button>
                          : <h3 className="text-sm font-medium">{subject}</h3>}
                        {pull && action?.kind !== 'pull' && (
                          <button type="button" className="text-xs text-muted-foreground hover:underline"
                            onClick={() => void factory().openUrl(pull)}>PR #{pull.split('/').at(-1)}</button>
                        )}
                      </div>
                      <p className="text-sm">{reason}</p>
                      {id === 'updater' && state.updater?.error && <p className="text-xs text-failed">{state.updater.message}<CopyDetails message={state.updater.message} /></p>}
                      {tried && <p className="text-xs text-muted-foreground">{tried}</p>}
                      {action ? <NextAction action={action} navigate={navigate} /> : <p className="text-xs text-muted-foreground">No action needed</p>}
                      {evidence?.length ? (
                        <details className="text-xs text-muted-foreground">
                          <summary className="cursor-pointer">Evidence checked</summary>
                          <ul className="ml-4 list-disc">{evidence.map((line) => <li key={line}>{line}</li>)}</ul>
                        </details>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
      </div>
    </div>
  );
}
