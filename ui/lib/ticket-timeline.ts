import type { Memory, TimelineStage } from './types';

const QUIET_MS = 5 * 60 * 1000;

export function timelineRows(memory: Memory | undefined, workerLive: boolean, now: number) {
  const stages = memory?.timeline || [];
  // Older jobs may have a recorded merge time even without stage history.
  const mergedAt = memory?.mergedAt;
  const completed: TimelineStage[] = mergedAt && !stages.some(({ stage }) => stage === 'completed')
    ? [{ stage: 'completed', detail: 'Pull request merged', startedAt: mergedAt, progressAt: mergedAt, endedAt: mergedAt }]
    : [];
  return [...stages, ...completed].map((stage) => {
    const live = stage.endedAt == null && (!stage.local || workerLive);
    return {
      ...stage,
      elapsed: Math.max(0, (stage.endedAt ?? (live ? now : stage.progressAt)) - stage.startedAt),
      quiet: live && !!stage.local && now - stage.progressAt >= QUIET_MS,
    };
  });
}
