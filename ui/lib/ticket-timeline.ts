import type { Memory, TimelineStage } from './types';

const QUIET_MS = 5 * 60 * 1000;

export function timelineRows(memory: Memory | undefined, workerLive: boolean, now: number) {
  const stages = memory?.timeline || [];
  // Older jobs may have a recorded merge time even without stage history.
  const mergedAt = memory?.mergedAt;
  const completed: TimelineStage[] = mergedAt && !stages.some(({ stage }) => stage === 'completed')
    ? [{ stage: 'completed', detail: 'Pull request merged', startedAt: mergedAt, progressAt: mergedAt, endedAt: mergedAt }]
    : [];
  const rows = [...stages, ...completed].map((stage) => {
    const live = stage.endedAt == null && (!stage.local || workerLive);
    return {
      ...stage,
      elapsed: Math.max(0, (stage.endedAt ?? (live ? now : stage.progressAt)) - stage.startedAt),
      quiet: live && !!stage.local && now - stage.progressAt >= QUIET_MS,
    };
  });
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
