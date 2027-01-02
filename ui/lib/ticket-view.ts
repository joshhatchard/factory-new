// Turns what Factory knows about a ticket into what a person needs to see:
// what is happening, and what they can do about it. No React, no DOM.
import type { FactoryApi, TicketActionResult } from './factory';
import type { CiStatus, FactoryState, Job, Memory, PendingTicket, Settings, Ticket, Usage, WaitText } from './types';

export type Group = 'needs' | 'working' | 'queued' | 'review' | 'done';
export type Tone = 'attention' | 'working' | 'done' | 'failed' | 'neutral';
export type IconName = 'draft' | 'needs' | 'failed' | 'working' | 'queued' | 'waiting' | 'review' | 'merged' | 'closed' | 'split';
export type ActionId = 'approve' | 'run-again' | 'run-review' | 'fix-again' | 'acknowledge-impact' | 'open-pr' | 'resume' | 'open-settings' | 'retry-cancellation';

export function runReview(api: Pick<FactoryApi, 'invoke'>, appId: string, number: number) {
  return api.invoke<TicketActionResult>('fixer:fix-again', appId, number);
}

export interface TicketView {
  actionId?: string;
  actionHead?: string | null;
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
  waiting: boolean;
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
  workerFull?: boolean;
  updateHeld?: boolean;
  updateWait?: WaitText | null;
  ci?: CiStatus;
  settings: Partial<Settings>;
}

const LABELS: Record<ActionId, string> = {
  approve: 'Approve',
  'run-again': 'Run again',
  'fix-again': 'Fix again',
  'run-review': 'Run review',
  'acknowledge-impact': 'Acknowledge impact',
  'open-pr': 'Open PR',
  resume: 'Resume fixing',
  'open-settings': 'Open settings',
  'retry-cancellation': 'Retry cancellation',
};

const LIMIT = /attempt limit|output budget|over the limit of/i;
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
  waiting?: boolean;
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

const RETRY = 'Factory checks again automatically.';
const WORKER = 'Waiting for a Factory worker to become available';
const PAUSED = 'Fixing is paused.';
const RESUME = 'Resume fixing to continue.';
// Allow a few 30-second scheduler polls before an old observation expires.
const fresh = (at?: number) => at !== undefined && Date.now() - at < 120_000;

function providerWait(mem: Memory, ctx: TicketContext): Outcome | null {
  const blocked = mem.blockedReason || '';
  const until = mem.blockedEngine ? ctx.cooldowns?.[mem.blockedEngine] : undefined;
  const future = (at?: number | null): at is number => typeof at === 'number' && at > Date.now();
  const time = (at: number) => new Date(at).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });
  if (COOLDOWN.test(blocked)) {
    const retryAt = future(until) ? until : undefined;
    return queued('Waiting for the provider cooldown.', retryAt ? `Factory retries automatically after ${time(retryAt)}.` : `${RETRY} Reset time is unknown.`, { waiting: true });
  }
  if (/capacity.*reserve|quota is unavailable or stale|rolling 24-hour allowance|already handling a Factory call/i.test(blocked)) {
    return queued(plain(blocked) + '.', future(mem.blockedResetAt) ? `${RETRY} Reported reset: ${time(mem.blockedResetAt)}.` : RETRY, { waiting: true });
  }
  return null;
}

function approved(mem: Memory, ctx: TicketContext): Outcome {
  const blocked = mem.blockedReason || '';
  const wait = (headline: string, detail = RETRY, actions: ActionId[] = []) =>
    queued(headline, detail, { waiting: true, icon: 'waiting', actions });
  if (ctx.updateHeld) return wait(ctx.updateWait?.headline || 'Waiting for the Factory update.', ctx.updateWait?.detail);
  if (ctx.settings.fixerPaused) return wait(PAUSED, RESUME, ['resume']);
  if (LIMIT.test(blocked)) {
    const what = /output/i.test(blocked) ? 'output' : 'AI call';
    return needs('Limit reached', `This ticket used its whole ${what} limit.`, 'Run it again to give it a fresh allowance.', ['run-again'], { waiting: true });
  }
  const duplicate = blocked.match(/^Duplicate of #(\d+)/);
  if (duplicate) return needs('Duplicate', `This looks like a copy of #${duplicate[1]}.`, 'Edit the ticket if it describes a different change.', [], { waiting: true });
  if (!fresh(mem.blockedAt) && blocked) return wait('The last queue reason is stale.', RETRY);
  const dependency = blocked.match(/^Depends on #(\d+)/);
  if (dependency) {
    const ref = `#${dependency[1]}`;
    if (blocked.endsWith('(cancelled)')) return wait(`Dependency ${ref} was cancelled.`, `Reopen and complete ${ref} so Factory can continue.`);
    if (blocked.endsWith('(unknown)')) return wait(`The status of dependency ${ref} is unknown.`);
    return wait(`Waiting for dependency ${ref} to be completed.`);
  }
  if (/^Waiting for #\d+ because /.test(blocked)) return wait(blocked);
  if (/overlapping|file scope/i.test(blocked)) return wait('Waiting for another ticket that may change the same files.');
  if (blocked.startsWith('Waiting for normal tickets')) return wait(blocked);
  const provider = providerWait(mem, ctx);
  if (provider) return provider;
  if (ctx.workerFull) return wait(WORKER + '.');
  return wait(blocked && blocked !== WORKER && blocked !== WORKER + '.' ? 'The current queue reason is unknown.' : 'Waiting for the next scheduling check.');
}

function ciWait(mem: Memory, ctx: TicketContext): Outcome {
  const wait = (headline: string, detail = RETRY) => review(headline, detail, { waiting: true, actions: [] });
  const ci = ctx.ci;
  if (!ci || ci.pr !== mem.pr || ci.unknown || !ci.state) return wait('GitHub CI status is unknown.');
  if (!fresh(ci.at)) return wait('The last GitHub CI status is stale.');
  if (ci.notStarted) {
    const since = mem.ciWait?.head === ci.head ? mem.ciWait.since : ci.at;
    const minutes = Math.floor((Date.now() - since) / 60_000);
    return wait(minutes >= 10 ? `Waiting for GitHub CI to start (${minutes} min).` : 'Waiting for GitHub CI to start.');
  }
  if (ci.state === 'pending') return wait('Waiting for GitHub CI to finish.');
  if (ci.state === 'failure') {
    if (ctx.workerFull) return wait(WORKER + '.');
    const provider = ci.blocked ? providerWait(ci.blocked, ctx) : null;
    if (provider) return review(provider.headline, provider.detail, { waiting: true, actions: provider.actions });
    if (LIMIT.test(ci.blocked?.blockedReason || '')) {
      return review('GitHub CI failed and this ticket reached its limit.', 'Raise the ticket limit in Settings so Factory can retry.', { waiting: true, actions: ['open-settings'] });
    }
    return wait('GitHub CI failed. Waiting for Factory to check whether it can retry.');
  }
  return wait('GitHub CI passed. Waiting for Factory to finish checking the PR.');
}

function pullRequest(mem: Memory, ctx: TicketContext): Outcome {
  const { settings } = ctx;
  const blocked = mem.blockedReason || '';
  const status = mem.reviewRepairStatus;
  const concerns = mem.reviewVerdict === 'concerns';
  const notes = concerns ? mem.reviewOutcome || null : null;
  const found = { notes, notesTitle: 'What the reviewer found' };
  const heldActions: ActionId[] = ['fix-again', 'open-pr'];
  const held = (headline: string, detail: string, reason: string) => needs('Held', headline, detail, heldActions, { ...found, reason });

  if (ctx.updateHeld) return review(ctx.updateWait?.headline || 'Waiting for the Factory update.', ctx.updateWait?.detail || RETRY, { waiting: true, actions: [] });
  if (status === 'running') return review('Factory is fixing the reviewer\'s notes.', 'Nothing to do until it finishes.', { ...found, reason: 'Fixing review notes' });
  if (status === 'review-pending') {
    if (mem.pr && mem.checkpointHead && mem.extraReviewHeads?.includes(mem.checkpointHead) && LIMIT.test(blocked)) {
      return needs('Held', 'The fix is finished. Only the review is left.', 'Run the review to give it a fresh allowance.', ['run-review', ...heldActions], { reason: 'Review limit reached' });
    }
    if (settings.fixerPaused) return review(PAUSED, RESUME, { waiting: true, actions: ['resume'] });
    if (ctx.workerFull) return review(WORKER + '.', RETRY, { waiting: true, actions: [] });
    const provider = fresh(mem.blockedAt) ? providerWait(mem, ctx) : null;
    if (provider) return review(provider.headline, provider.detail, { waiting: true, actions: provider.actions });
    return review('The fix is finished. Waiting for a fresh review.', RETRY, { waiting: true, actions: [] });
  }
  if (concerns || status === 'manual') {
    if (blocked.startsWith('A reviewer found a real bug')) {
      const reason = 'The automatic repair round limit was reached. The review still has findings.';
      return held(reason, 'Open the PR to see the change and the review findings.', reason);
    }
    if (/^(The review could not be classified|Factory could not (tell whether|verify blocker identities))/.test(blocked)) {
      return needs('Held', blocked, 'Read the review before deciding what to do.', ['open-pr', ...heldActions.filter((action) => action !== 'open-pr')], { ...found, reason: blocked });
    }
    // Mirrors maybeStartReviewRepair: will Factory still act on these notes?
    const repairComing = !status && !!mem.reviewOutcome?.trim() && !mem.reviewIncomplete && !mem.reviewHighRisk && settings.requireDiffReview !== false && !LIMIT.test(blocked);
    if (repairComing) {
      if (settings.fixerPaused) return review(PAUSED, RESUME, { ...found, waiting: true, actions: ['resume'] });
      if (ctx.workerFull) return review(WORKER + '.', RETRY, { ...found, waiting: true, actions: [] });
      const provider = fresh(mem.blockedAt) ? providerWait(mem, ctx) : null;
      if (provider) return review(provider.headline, provider.detail, { ...found, waiting: true, actions: provider.actions });
      const headline = fresh(mem.blockedAt) && blocked.startsWith('Waiting for the engine') ? blocked + '.' : 'Waiting to send the review notes back to the worker.';
      return review(headline, RETRY, { ...found, waiting: true, actions: [] });
    }
    if (concerns) {
      const headline = blocked ? plain(blocked) : 'The reviewer found a blocker.';
      return held(headline, 'Use Fix again to request a targeted repair, or open the PR to inspect the findings.', 'Review concerns');
    }
    return needs('Held', 'This change needs a manual review.', plain(blocked) || 'Open the PR and review the change.',
      ['open-pr', ...heldActions.filter((action) => action !== 'open-pr')], { ...found, reason: 'Needs a manual review' });
  }
  const ready = mem.reviewVerdict === 'clean' && mem.reviewedSha === mem.checkpointHead;
  if (NEVER_MERGES.test(blocked) && !(settings.autoMerge === false && ready)) {
    return needs('Held', 'Factory will not merge this one by itself.', `${plain(blocked).replace(/^./, (c) => c.toUpperCase())}. Inspect the PR.`, heldActions, { ...found, reason: 'Needs you to merge' });
  }
  if (ctx.ci && ['none', 'pending'].includes(ctx.ci.state)) return ciWait(mem, ctx);
  if (settings.autoMerge === false) {
    return review(ready ? 'This is ready for you to merge.' : 'The PR is open for you to check and merge.', 'Auto-merge is off. Open the PR on GitHub.', { tone: 'done', waiting: true, reason: ready ? 'Ready to merge' : 'Waiting for you to merge' });
  }
  if (settings.fixerPaused) return review(PAUSED, RESUME, { waiting: true, actions: ['resume'] });
  return ciWait(mem, ctx);
}

function outcome(ticket: Ticket, mem: Memory, job: Job | undefined, ctx: TicketContext): Outcome {
  const merged = mem.outcome === 'merged' || mem.outcomeRecorded;
  if (merged) return {
    ...done('Merged', 'merged', 'This fix is merged.', mem.followUp?.commentOnly || 'Nothing to do.', 'done'),
    actions: ['open-pr'],
  };
  if (!job && (mem.cancelled || (ticket.closed && (mem.cancelRequested || ticket.stateReason === 'not_planned')))) {
    return done('Cancelled', 'closed', 'This ticket was cancelled.', '');
  }
  if (mem.cancelError) return needs('Cancellation unconfirmed', 'Factory could not confirm cancellation.', mem.cancelError, ['retry-cancellation'], { waiting: true });
  if (mem.cancelRequested) return { ...working('Factory is cancelling this ticket.', 'Factory is waiting for the worker to stop, then it will confirm closure with GitHub.', 'Cancelling'), status: 'Cancelling', waiting: true };
  if (ticket.closed) return done('Closed', 'closed', 'This ticket is closed.', 'Nothing to do.');
  if (mem.stallAlert) return needs('Stalled', mem.stallAlert.reason, 'Factory has not seen any progress.', mem.pr ? ['open-pr'] : []);
  if (job?.phase === 'local-checks') return { ...working('Waiting for local checks.', `${job.step}. Factory continues automatically when this step finishes.`, job.step), waiting: true };
  if (job) return working('An engine is working on this ticket.', job.step, job.step);
  if (mem.actionRequired) {
    const action = mem.actionRequired;
    const actions: ActionId[] = action.kind === 'approve-impact' ? ['acknowledge-impact', 'open-pr']
      : action.pr ? ['open-pr'] : [];
    return needs('Held', action.reason, [action.request, action.tried, action.next].join(' '), actions,
      { notes: mem.reviewOutcome, notesTitle: 'Review findings' });
  }
  switch (ticket.state) {
    case 'split': return done('Split up', 'split', 'This ticket was split into smaller ones.', 'Work happens on those. You can close this one.');
    case 'drafting': return working('Factory is writing up this ticket.', 'It will be ready in a moment.', 'Writing up');
    case 'working': return { ...working('The worker status is unknown.', RETRY, 'Working'), waiting: true };
    case 'needsHelp': return stopped(ticket, mem);
    case 'approved': return approved(mem, ctx);
    case 'prOpen': return pullRequest(mem, ctx);
    default: return needs('Needs approval', 'This ticket is waiting for your approval.', 'Approve it to start work. Edit it first if the text is wrong.', ['approve'], { waiting: true, icon: 'draft', reason: 'Waiting for approval' });
  }
}

export function ticketView(ticket: Ticket, ctx: TicketContext): TicketView {
  const mem = ctx.memory || {};
  const job = ctx.jobs?.find((j) => j.number === ticket.number && j.repo === ctx.repo);
  const engineId = ticket.engine || ctx.appEngine || ctx.settings.defaultEngine || 'claude';
  const result = outcome(ticket, mem, job, ctx);
  const prUrl = mem.pr ? `https://github.com/${ctx.repo}/pull/${mem.pr}` : null;
  const openTicket = !ticket.closed && !mem.outcomeRecorded && !mem.cancelRequested && !mem.cancelled;
  const busy = !!job || ticket.state === 'drafting' || ticket.state === 'working';
  return {
    number: ticket.number,
    actionId: mem.actionRequired?.id,
    actionHead: mem.actionRequired?.head,
    title: ticket.title,
    group: result.group,
    status: result.status,
    icon: result.icon,
    tone: result.tone,
    headline: result.headline,
    detail: result.detail,
    reason: result.reason || (result.waiting ? result.headline : '') || (result.group === 'done' ? result.status : ''),
    notes: result.notes || null,
    notesTitle: result.notesTitle || '',
    actions: (result.actions || []).filter((id) => id !== 'open-pr' || prUrl).map((id, index) => ({ id, label: LABELS[id], primary: index === 0 })),
    summary: mem.followUp?.commentOnly || (result.waiting ? result.headline : result.reason?.endsWith('.') ? result.reason : result.headline),
    waiting: !!result.waiting,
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
      workerFull: state.fixer?.workerFull,
      updateHeld: state.fixer?.updateHeld,
      updateWait: state.updater?.wait,
      ci: state.fixer?.ciStatus?.[`${app.repo}#${t.number}`],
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
