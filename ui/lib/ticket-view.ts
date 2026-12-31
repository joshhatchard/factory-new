// Turns what Factory knows about a ticket into what a person needs to see:
// what is happening, and what they can do about it. No React, no DOM.
import type { FactoryApi, TicketActionResult } from './factory';
import type { FactoryState, Job, Memory, PendingTicket, Settings, Ticket, Usage } from './types';

export type Group = 'needs' | 'working' | 'queued' | 'review' | 'done';
export type Tone = 'attention' | 'working' | 'done' | 'failed' | 'neutral';
export type IconName = 'draft' | 'needs' | 'failed' | 'working' | 'queued' | 'waiting' | 'review' | 'merged' | 'closed' | 'split';
export type ActionId = 'approve' | 'run-again' | 'run-review' | 'fix-again' | 'merge-anyway' | 'open-pr' | 'resume' | 'open-settings' | 'retry-cancellation';

export function runReview(api: Pick<FactoryApi, 'invoke'>, appId: string, number: number) {
  return api.invoke<TicketActionResult>('fixer:fix-again', appId, number);
}

export interface TicketView {
  number: number;
  title: string;
  group: Group;
  status: string;
  icon: IconName;
  tone: Tone;
  headline: string;
  detail: string;
  reason: string;
  notes: string | null;
  notesTitle: string;
  actions: { id: ActionId; label: string; primary: boolean }[];
  prNumber: number | null;
  summary: string;
  ciNotice: string | null;
  tools: { edit: boolean; tidy: boolean; close: boolean };
  engineId: string;
  liveEngine: string | null;
  size: string | null;
  prUrl: string | null;
  updated: number;
}

export interface TicketContext {
  appId: string;
  repo: string;
  appEngine?: string | null;
  memory?: Memory;
  jobs?: Job[];
  cooldowns?: Record<string, number>;
  settings: Partial<Settings>;
}

const LABELS: Record<ActionId, string> = {
  approve: 'Approve',
  'run-again': 'Run again',
  'fix-again': 'Fix again',
  'run-review': 'Run review',
  'merge-anyway': 'Merge anyway',
  'open-pr': 'Open PR',
  resume: 'Resume fixing',
  'open-settings': 'Open settings',
  'retry-cancellation': 'Retry cancellation',
};

const LIMIT = /attempt limit|output budget|over the limit of/i;
const CAPACITY = /capacity remaining/i;
const COOLDOWN = /cooldown|rate limit|usage limit/i;
// Gates in tryMerge that never clear without a person.
const NEVER_MERGES = /manual merge required|manual review required|human approval required|not been reviewed|did not complete|changed paths are unknown/i;

export function clockTime(at: number): string {
  return new Date(at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).replace(/\u202f/g, ' ');
}

// Factory's stored reasons use its own words; say them plainly.
function plain(reason: string): string {
  return reason
    .replace(/Try again/g, 'Run again')
    .replace(/\bpaid calls?\b/g, 'AI calls')
    .replace(/\bpaid engine job\b/g, 'AI call');
}

type Outcome = Pick<TicketView, 'group' | 'status' | 'icon' | 'tone' | 'headline' | 'detail'> & {
  reason?: string;
  notes?: string | null;
  notesTitle?: string;
  actions?: ActionId[];
};

const needs = (status: string, headline: string, detail: string, actions: ActionId[], extra: Partial<Outcome> = {}): Outcome =>
  ({ group: 'needs', status, icon: 'needs', tone: 'attention', headline, detail, actions, ...extra });
const queued = (headline: string, detail: string, extra: Partial<Outcome> = {}): Outcome =>
  ({ group: 'queued', status: 'Queued', icon: 'queued', tone: 'neutral', headline, detail, ...extra });
const review = (headline: string, detail: string, extra: Partial<Outcome> = {}): Outcome =>
  ({ group: 'review', status: 'In review', icon: 'review', tone: 'working', headline, detail, actions: ['open-pr'], ...extra });
const done = (status: string, icon: IconName, headline: string, detail: string, tone: Tone = 'neutral'): Outcome =>
  ({ group: 'done', status, icon, tone, headline, detail });
const working = (headline: string, detail: string, reason: string): Outcome =>
  ({ group: 'working', status: 'Working', icon: 'working', tone: 'working', headline, detail, reason });

function stopped(ticket: Ticket, mem: Memory): Outcome {
  const why = ticket.reason || mem.blockedReason;
  return needs('Stopped', 'Factory stopped working on this ticket.', 'Read why below, then run it again. That gives it a fresh allowance.', ['run-again', 'open-pr'], {
    icon: 'failed', tone: 'failed', reason: 'Stopped', notes: why ? plain(why) : null, notesTitle: 'Why it stopped',
  });
}

function approved(mem: Memory, engineId: string, ctx: TicketContext): Outcome {
  const blocked = mem.blockedReason || '';
  const until = ctx.cooldowns?.[engineId];
  if (LIMIT.test(blocked)) {
    const what = /output/i.test(blocked) ? 'output' : 'AI call';
    return needs('Limit reached', `This ticket used its whole ${what} limit.`, 'Run it again to give it a fresh allowance.', ['run-again'], { reason: `${what === 'output' ? 'Output' : 'AI call'} limit reached` });
  }
  const duplicate = blocked.match(/^Duplicate of #(\d+)/);
  if (duplicate) return needs('Duplicate', `This looks like a copy of #${duplicate[1]}.`, 'Close it, or edit the text if it is a different job.', [], { reason: `Duplicate of #${duplicate[1]}` });
  if (CAPACITY.test(blocked)) return needs('Held back', 'Factory is saving the rest of this engine.', 'Update its remaining capacity in Settings, or pick another engine.', ['open-settings'], { reason: 'Capacity reserve reached' });
  if (/capacity.*reserve|quota is unavailable or stale|rolling 24-hour allowance/i.test(blocked)) {
    return queued('Waiting for provider capacity.', 'Factory checks again automatically.', { icon: 'waiting', actions: ['open-settings'], reason: plain(blocked) });
  }
  if (ctx.settings.fixerPaused) return queued('Fixing is paused.', 'Resume fixing to start this ticket.', { reason: 'Paused', actions: ['resume'] });
  const dependency = blocked.match(/^Depends on #(\d+)/);
  if (dependency) return queued(`Waiting for #${dependency[1]} to be finished.`, 'It starts by itself after that.', { icon: 'waiting', reason: `Waiting for #${dependency[1]}` });
  if (/overlapping|file scope/i.test(blocked)) return queued('Waiting for another ticket that may change the same files.', 'It starts by itself when that ticket finishes.', { icon: 'waiting', reason: 'Waiting for another ticket' });
  if (until || COOLDOWN.test(blocked)) {
    const when = until ? ` at ${clockTime(until)}` : ' soon';
    return queued('The engine hit its usage limit.', `It resets${when} and this starts by itself. You can also pick another engine.`, { icon: 'waiting', reason: `Engine resets${when}` });
  }
  return queued('Waiting for its turn.', 'Factory starts it by itself. Nothing to do.', blocked ? { reason: plain(blocked), detail: plain(blocked) } : {});
}

function ciNotice(mem: Memory): string | null {
  if (!mem.ciWait) return null;
  const minutes = Math.floor((Date.now() - mem.ciWait.since) / 60_000);
  return minutes >= 10 ? `GitHub has not started checks for this PR yet (waiting ${minutes} min). Nothing is wrong with the code.` : null;
}

function pullRequest(mem: Memory, ctx: TicketContext): Outcome {
  const { settings } = ctx;
  const blocked = mem.blockedReason || '';
  const status = mem.reviewRepairStatus;
  const concerns = mem.reviewVerdict === 'concerns';
  const notes = concerns ? mem.reviewOutcome || null : null;
  const found = { notes, notesTitle: 'What the reviewer found' };
  const heldActions: ActionId[] = mem.checkpointHead ? ['fix-again', 'merge-anyway', 'open-pr'] : ['fix-again', 'open-pr'];
  const held = (headline: string, detail: string, reason: string) => needs('Held', headline, detail, heldActions, { ...found, reason });

  if (status === 'running') return review('Factory is fixing the reviewer\'s notes.', 'Nothing to do until it finishes.', { ...found, reason: 'Fixing review notes' });
  if (status === 'review-pending') {
    if (mem.pr && mem.checkpointHead && mem.extraReviewHeads?.includes(mem.checkpointHead) && LIMIT.test(blocked)) {
      return needs('Held', 'The fix is finished. Only the review is left.', 'Run the review to give it a fresh allowance.', ['run-review', ...heldActions], { reason: 'Review limit reached' });
    }
    return review('The fix is finished. Only the review is left.', settings.fixerPaused ? 'Fixing is paused.' : blocked && !LIMIT.test(blocked) ? plain(blocked) : 'Factory will run it automatically.', {
      reason: 'Waiting for review', actions: settings.fixerPaused ? ['resume', 'open-pr'] : ['open-pr'],
    });
  }
  if (concerns || status === 'manual') {
    if (blocked.startsWith('A reviewer found a real bug')) {
      return held(blocked, 'Open the PR to see the change and the review findings.', blocked);
    }
    if (blocked.startsWith('The review could not be classified')) {
      return needs('Held', blocked, 'Read the review before deciding what to do.', ['open-pr', ...heldActions.filter((action) => action !== 'open-pr')], { ...found, reason: blocked });
    }
    // Mirrors maybeStartReviewRepair: will Factory still act on these notes?
    const repairComing = !status && !!mem.reviewOutcome?.trim() && !mem.reviewIncomplete && !mem.reviewHighRisk && settings.requireDiffReview !== false && !LIMIT.test(blocked);
    if (repairComing) {
      const waiting = settings.fixerPaused ? 'Fixing is paused.' : blocked && !/did not explicitly report clean/.test(blocked) ? plain(blocked) : '';
      return review('Factory will send the notes back to the worker.', waiting || 'Nothing to do.', {
        ...found, reason: 'Notes going back to the worker', actions: settings.fixerPaused ? ['resume', 'open-pr'] : ['open-pr'],
      });
    }
    const why = /still has concerns/.test(blocked) ? 'Factory already tried to fix it once. ' : blocked && !LIMIT.test(blocked) ? `${plain(blocked)}. ` : LIMIT.test(blocked) ? 'Fixing the notes would pass this ticket\'s limit. ' : '';
    return held(concerns ? 'The reviewer has concerns about this change.' : 'This change needs you before it can merge.', `${why.replace(/\.\. $/, '. ')}Fix it again or merge it anyway.`, concerns ? 'Review concerns' : 'Needs a manual review');
  }
  const notice = ciNotice(mem);
  if (notice) return review(notice, 'Factory will continue when the checks finish.', { reason: notice });
  const ready = mem.reviewVerdict === 'clean' && mem.reviewedSha === mem.checkpointHead;
  if (NEVER_MERGES.test(blocked) && !(settings.autoMerge === false && ready)) {
    return needs('Held', 'Factory will not merge this one by itself.', `${plain(blocked).replace(/^./, (c) => c.toUpperCase())}. Check the PR, then merge it.`, heldActions, { ...found, reason: 'Needs you to merge' });
  }
  if (settings.autoMerge === false) {
    return review(ready ? 'This is ready for you to merge.' : 'The PR is open for you to check and merge.', 'Auto-merge is off. Open the PR on GitHub.', { tone: 'done', reason: ready ? 'Ready to merge' : 'Waiting for you to merge' });
  }
  if (settings.fixerPaused) return review('Fixing is paused.', 'Resume fixing so Factory can merge this.', { reason: 'Paused', actions: ['resume', 'open-pr'] });
  return review(ready ? 'The review is clean. Waiting to merge.' : 'The PR is open and being checked.', 'Factory merges it when GitHub checks pass.', { reason: ready ? 'Waiting to merge' : 'Checks running' });
}

function outcome(ticket: Ticket, mem: Memory, job: Job | undefined, engineId: string, ctx: TicketContext): Outcome {
  const merged = mem.outcome === 'merged' || mem.outcomeRecorded;
  if (merged) return {
    ...done('Merged', 'merged', 'This fix is merged.', mem.followUp?.commentOnly || 'Nothing to do.', 'done'),
    actions: ['open-pr'],
  };
  if (!job && (mem.cancelled || (ticket.closed && (mem.cancelRequested || ticket.stateReason === 'not_planned')))) {
    return done('Cancelled', 'closed', 'This ticket was cancelled.', '');
  }
  if (mem.cancelError) return needs('Cancellation unconfirmed', 'Factory could not confirm cancellation.', mem.cancelError, ['retry-cancellation']);
  if (mem.cancelRequested) return { ...working('Factory is cancelling this ticket.', 'Waiting for the worker to stop and GitHub to confirm closure.', 'Cancelling'), status: 'Cancelling' };
  if (ticket.closed) return done('Closed', 'closed', 'This ticket is closed.', 'Nothing to do.');
  if (job) return working('An engine is working on this ticket.', job.step, job.step);
  switch (ticket.state) {
    case 'split': return done('Split up', 'split', 'This ticket was split into smaller ones.', 'Work happens on those. You can close this one.');
    case 'drafting': return working('Factory is writing up this ticket.', 'It will be ready in a moment.', 'Writing up');
    case 'working': return working('This ticket is marked as being worked on.', 'No engine on this Mac has reported a step yet.', 'Working');
    case 'needsHelp': return stopped(ticket, mem);
    case 'approved': return approved(mem, engineId, ctx);
    case 'prOpen': return pullRequest(mem, ctx);
    default: return needs('Needs approval', 'This ticket is waiting for your approval.', 'Approve it to start work. Edit it first if the text is wrong.', ['approve'], { icon: 'draft', reason: 'Waiting for approval' });
  }
}

export function ticketView(ticket: Ticket, ctx: TicketContext): TicketView {
  const mem = ctx.memory || {};
  const job = ctx.jobs?.find((j) => j.number === ticket.number && j.repo === ctx.repo);
  const engineId = ticket.engine || ctx.appEngine || ctx.settings.defaultEngine || 'claude';
  const result = outcome(ticket, mem, job, engineId, ctx);
  const prUrl = mem.pr ? `https://github.com/${ctx.repo}/pull/${mem.pr}` : null;
  const notice = result.group !== 'done' ? ciNotice(mem) : null;
  const openTicket = !ticket.closed && !mem.outcomeRecorded && !mem.cancelRequested && !mem.cancelled;
  const busy = !!job || ticket.state === 'drafting' || ticket.state === 'working';
  return {
    number: ticket.number,
    title: ticket.title,
    group: result.group,
    status: result.status,
    icon: result.icon,
    tone: result.tone,
    headline: result.headline,
    detail: result.detail,
    reason: result.reason || (result.group === 'done' ? result.status : ''),
    notes: result.notes || null,
    notesTitle: result.notesTitle || '',
    actions: (result.actions || []).filter((id) => id !== 'open-pr' || prUrl).map((id, index) => ({ id, label: LABELS[id], primary: index === 0 })),
    summary: mem.followUp?.commentOnly || (result.reason?.endsWith('.') ? result.reason : result.headline),
    ciNotice: notice === result.headline ? null : notice,
    prNumber: mem.pr ?? null,
    tools: {
      edit: openTicket && !busy && ['new', 'draft', 'needsHelp', 'approved'].includes(ticket.state),
      tidy: openTicket && !busy,
      close: openTicket,
    },
    engineId,
    liveEngine: job?.engine || null,
    size: ticket.labels.find((l) => l.startsWith('size:'))?.slice(5) || null,
    prUrl,
    updated: mem.mergedAt || Date.parse(ticket.updatedAt) || 0,
  };
}

export interface UsageSummary {
  calls: { used: number | null; limit: number };
  output: { used: number | null; limit: number };
  input: number | null;
  cached: number | null;
  retries: number | null;
}

// Limits mirror Fixer.limitsFor for tickets that have not run yet.
export function usageSummary(usage?: Usage, memory?: Memory, settings: Partial<Settings> = {}): UsageSummary {
  const budget = Number(settings.ticketOutputBudget || 0);
  const limits = usage?.limits || {
    attempts: Number(settings.ticketAttemptLimit || 5) + (memory?.extraAttempts || 0),
    output: budget ? budget + (memory?.extraOutput || 0) : 0,
  };
  return {
    calls: { used: usage?.paidAttempts ?? null, limit: limits.attempts },
    output: { used: usage?.totals.outputTokens ?? null, limit: limits.output },
    input: usage?.totals.inputTokens ?? null,
    cached: usage?.totals.cacheReadTokens ?? null,
    retries: usage?.retries ?? null,
  };
}

export const GROUPS: { id: Group; title: string }[] = [
  { id: 'needs', title: 'Needs you' },
  { id: 'working', title: 'Working' },
  { id: 'queued', title: 'Queued' },
  { id: 'review', title: 'In review' },
  { id: 'done', title: 'Done' },
];

export function viewsFor(state: FactoryState, appId: string): TicketView[] {
  const app = state.apps.find((a) => a.id === appId);
  if (!app) return [];
  return (state.tickets?.[appId]?.items || []).map((t) =>
    ticketView(t, {
      appId,
      repo: app.repo || '',
      appEngine: app.engine,
      memory: state.fixer?.memory[`${app.repo}#${t.number}`],
      jobs: state.fixer?.jobs,
      cooldowns: state.fixer?.cooldowns,
      settings: state.settings,
    }),
  );
}

export interface TicketGroup {
  id: Group;
  title: string;
  rows: TicketView[];
  pending: PendingTicket[];
}

export function buildList(state: FactoryState, appId: string): TicketGroup[] {
  const views = viewsFor(state, appId);
  const pending = (state.pendingTickets || []).filter((p) => p.appId === appId);
  return GROUPS.map(({ id, title }) => ({
    id,
    title,
    rows: views.filter((v) => v.group === id).sort((a, b) => (id === 'done' ? b.updated - a.updated : a.number - b.number)),
    pending: id === 'working' ? pending : [],
  })).filter((g) => g.rows.length || g.pending.length);
}

export function needsYouCount(state: FactoryState, appId: string): number {
  return viewsFor(state, appId).filter((v) => v.group === 'needs').length;
}
