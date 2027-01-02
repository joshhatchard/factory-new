import { useEffect, useState } from 'react';
import { FactoryReportAction } from '@/components/factory-report-action';
import { timelineRows } from '@/lib/ticket-timeline';
import type { Memory, TimelineStage } from '@/lib/types';

const LABELS: Record<TimelineStage['stage'], string> = {
  queued: 'Queued',
  coding: 'Coding',
  'local-checks': 'Local checks',
  publishing: 'Preparing PR',
  pushing: 'Pushing to GitHub',
  'pr-opening': 'Waiting for GitHub',
  pr: 'PR opened',
  ci: 'GitHub CI',
  review: 'Review',
  repair: 'Repair',
  model: 'Model changed',
  completed: 'Completed',
  cancelled: 'Cancelled',
};

const timestamp = new Intl.DateTimeFormat(undefined, {
  month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit',
});

function Time({ at }: { at: number }) {
  const date = new Date(at);
  return <time dateTime={date.toISOString()}>{timestamp.format(date)}</time>;
}

function duration(ms: number) {
  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  if (hours) return `${hours}h ${minutes % 60}m`;
  if (minutes) return `${minutes}m ${seconds % 60}s`;
  return seconds ? `${seconds}s` : '<1s';
}

export function TicketTimeline({ memory, workerLive, appId, number, closed }: {
  memory?: Memory; workerLive: boolean; appId: string; number: number; closed: boolean;
}) {
  const [now, setNow] = useState(Date.now);
  const ticking = memory?.timeline?.some((row) => row.endedAt == null && (!row.local || workerLive));
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [ticking]);

  const rows = timelineRows(memory, workerLive, now);
  const available = !closed && !memory?.cancelRequested && !memory?.cancelled && !memory?.outcomeRecorded
    && (!!memory?.reportFailure || rows.some((row) => row.quiet));
  const reportAction = <FactoryReportAction source={{ kind: 'ticket', appId, number }} available={available} />;
  if (!rows.length) return available ? reportAction : null;
  return (
    <section aria-label="Ticket timeline" className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">Timeline</h3>
        {reportAction}
      </div>
      <ol className="space-y-2 border-l pl-3 text-xs">
        {rows.map((row, index) => (
          <li key={`${row.stage}-${row.startedAt}-${index}`} className="space-y-0.5">
            <div className="flex flex-wrap items-baseline justify-between gap-x-2">
              <span className="font-medium">{LABELS[row.stage]}</span>
              {row.elapsed != null && <span className="text-muted-foreground tabular-nums">{duration(row.elapsed)}</span>}
            </div>
            <p className="text-muted-foreground">{row.startedAt == null
              ? (row.stage === 'cancelled' ? 'Cancellation time unknown' : 'Opening time unknown')
              : <>Started <Time at={row.startedAt} /></>}</p>
            <p className="text-muted-foreground">
              {row.detail}{row.progressAt != null && <> · Last progress <Time at={row.progressAt} /></>}
            </p>
            {row.quiet && <p className="font-medium text-attention">No recent local activity</p>}
            {row.interrupted && <p className="text-muted-foreground">Interrupted · elapsed through last observation</p>}
          </li>
        ))}
      </ol>
    </section>
  );
}
