import type { Memory, TimelineStage } from './types';

const QUIET_MS = 5 * 60 * 1000;

type TimelineRow = Omit<TimelineStage, 'startedAt'> & {
  startedAt: number | null;
  elapsed: number | null;
  quiet: boolean;
};

export function timelineRows(memory: Memory | undefined, workerLive: boolean, now: number) {
  const stages = memory?.timeline || [];
  // Older jobs may have a recorded merge time even without stage history.
  const mergedAt = memory?.mergedAt;
  const completed: TimelineStage[] = mergedAt && !stages.some(({ stage }) => stage === 'completed')
    ? [{ stage: 'completed', detail: 'Pull request merged', startedAt: mergedAt, progressAt: mergedAt, endedAt: mergedAt }]
    : [];
  const rows: TimelineRow[] = [...stages, ...completed].map((stage) => {
    const live = stage.endedAt == null && (!stage.local || workerLive);
    return {
      ...stage,
      elapsed: Math.max(0, (stage.endedAt ?? (live ? now : stage.progressAt ?? stage.startedAt)) - stage.startedAt),
      quiet: live && !!stage.local && stage.progressAt != null && now - stage.progressAt >= QUIET_MS,
    };
  });
  if (memory?.cancelled && !stages.some(({ stage }) => stage === 'cancelled')) {
    rows.push({
      stage: 'cancelled',
      detail: 'Cancellation confirmed',
      startedAt: null,
      progressAt: null,
      endedAt: null,
      elapsed: null,
      quiet: false,
    });
  }
  if (!memory?.pr || stages.some(({ stage }) => stage === 'pr')) return rows;

  const at = memory.prOpenedAt ?? null;
  return [{
    stage: 'pr' as const,
    detail: `PR #${memory.pr} opened`,
    startedAt: at,
    progressAt: at,
    endedAt: at,
    elapsed: at == null ? null : 0,
    quiet: false,
    interrupted: false,
  }, ...rows];
}
