import type { FactoryState, Memory, Ticket } from './types';

export type Tab = 'tickets' | 'app' | 'factory' | 'health' | 'settings';
export type FactoryRoute =
  | { tab: Tab }
  | { tab: 'app'; appId: string }
  | { tab: 'tickets'; appId: string }
  | { tab: 'tickets'; appId: string; number: number };

export type HealthAction =
  | { kind: 'navigate'; target: FactoryRoute; label: string }
  | { kind: 'pull'; url: string; label: string }
  | { kind: 'draft-updater' };

export function parseFactoryRoute(value: string): FactoryRoute {
  const [name, query] = value.replace(/^#/, '').replace(/^view=/, '').split('?');
  const params = new URLSearchParams(query);
  const appId = params.get('app');
  if (name === 'health' || name === 'factory' || name === 'settings') return { tab: name };
  if (name === 'app' || name === 'apps') return appId ? { tab: 'app', appId } : { tab: 'app' };
  if (name === 'tickets' && appId) {
    const ticket = params.get('ticket');
    if (ticket === null) return { tab: 'tickets', appId };
    const number = Number(ticket);
    if (/^[1-9]\d*$/.test(ticket) && Number.isSafeInteger(number)) return { tab: 'tickets', appId, number };
  }
  return { tab: 'tickets' };
}

export function factoryRouteHash(target: FactoryRoute) {
  const query = new URLSearchParams();
  if ('appId' in target) query.set('app', target.appId);
  if ('number' in target) query.set('ticket', String(target.number));
  return '#' + target.tab + (query.size ? '?' + query : '');
}

export function githubLink(repo: string, kind: 'issues' | 'pull', number?: number) {
  if (!/^[a-z\d]+(?:-[a-z\d]+)*\/(?!\.{1,2}$)[\w.-]+$/i.test(repo)
      || number == null || !Number.isSafeInteger(number) || number < 1) return null;
  return `https://github.com/${repo}/${kind}/${number}`;
}

type Group = 'needs' | 'waiting' | 'unknown' | 'healthy';
interface Diagnosis {
  group: Group;
  reason: string;
  tried?: string;
  action?: HealthAction;
  evidence?: string[];
}

interface HealthItem extends Diagnosis {
  id: string;
  subject: string;
  ticket?: FactoryRoute;
  pull?: string | null;
}

const navigate = (target: FactoryRoute, label: string): HealthAction => ({ kind: 'navigate', target, label });
const waiting = (reason: string, tried?: string): Diagnosis => ({ group: 'waiting', reason, tried });
const unknown = (reason: string, evidence: string[]): Diagnosis => ({ group: 'unknown', reason, evidence });
const checked = (at: number | null | undefined) => typeof at === 'number' && Number.isFinite(at) && at > 0 ? at : null;

const STEP: Record<string, string> = {
  'installed-build': 'Read the installed build', check: 'Check for an eligible update', stage: 'Prepare the candidate',
  handoff: 'Hand off the update', install: 'Install the candidate',
};

function updaterDiagnosis(state: FactoryState): Diagnosis | null {
  const health = state.updater?.health;
  const phase = health?.phase;
  const managed = state.apps.filter((app) => health?.managedAppIds?.includes(app.id));
  if ((phase === 'available' || phase === 'staged') && managed.length) {
    const since = checked(health?.stagedAt);
    return {
      group: 'needs', reason: `The update is waiting for ${managed.map((app) => app.name).join(', ')} to stop.`,
      tried: phase === 'staged' ? `Factory staged the candidate${since ? ` on ${new Date(since).toLocaleString()}` : ''}. It installs when they stop or Factory relaunches.`
        : 'Factory found an eligible update.',
      action: navigate({ tab: 'app', appId: managed[0].id }, `Open ${managed[0].name} to stop it`),
      evidence: ['Managed runners. Factory checks again automatically.'],
    };
  }
  if (phase === 'failed' && health?.failure) {
    const { step, code, at } = health.failure;
    return {
      group: 'needs', reason: code === 'handoff-pending' ? 'An update handoff needs attention.'
        : code === 'install-blocked' ? 'The updater recorded a blocked installation.' : 'The updater stopped with an error.',
      tried: STEP[step],
      action: { kind: 'draft-updater' },
      evidence: [`Reason code: ${code}`, ...(checked(at) ? [`Observed ${new Date(at!).toLocaleString()}`] : [])],
    };
  }
  switch (phase) {
    case 'bootstrap-required': return {
      group: 'needs', reason: 'The local build stamp is missing. Run the signed bootstrap to enable updates.',
    };
    case 'current': return null;
    case 'off': return { group: 'healthy', reason: 'Automatic updates are off.' };
    case 'unavailable': return { group: 'healthy', reason: 'Automatic updates are unavailable for this build.' };
    case 'ci': return waiting('Waiting for required CI on the update. Factory checks again automatically.');
    case 'available': return waiting('An update is available. Factory checks again automatically.');
    case 'checking': return waiting('Factory is checking for an eligible update.');
    case 'preparing': return waiting('Factory is preparing and verifying an update.');
    case 'installing': return waiting('Factory handed off the update for installation.');
    case 'staged': return waiting(health?.jobsDraining ? 'The update is staged. Waiting for Factory work to finish.'
      : 'The update is staged. Factory installs it at the next idle moment.');
    case 'drain-retry': return waiting('Factory work did not finish before the update wait expired. Factory checks again automatically.');
    case 'changed': return waiting('The candidate changed during staging. Factory checks again automatically.');
    case 'unchecked': return unknown('Factory has yet to check for updates.', ['Updater snapshot']);
    default: return unknown('The current updater reason is unknown.', ['Updater snapshot', 'Managed runners']);
  }
}

function queueReason(mem: Memory, now: number): Diagnosis | null {
  const reason = mem.blockedReason || '';
  // Match known scheduler messages. Never make arbitrary engine output a diagnosis.
  if (!reason || !fresh(mem.blockedAt, now)) return null;
  const dependency = /^Depends on #(\d+) to be completed(?: \((cancelled|unknown)\))?$/.exec(reason);
  if (dependency) {
    const [, number, status] = dependency;
    if (status === 'unknown') return unknown(`Dependency #${number} status is unknown.`, ['Queue decision', 'GitHub dependency lookup']);
    if (status === 'cancelled') return waiting(`Dependency #${number} was cancelled. Factory still requires a completed dependency.`);
    return waiting(`Waiting for dependency #${number} to complete.`, 'Factory checked the dependency on GitHub.');
  }
  const overlap = /^Waiting for #(\d+) because /.exec(reason);
  if (overlap) return waiting(`Waiting for ticket #${overlap[1]} because the work scopes could overlap.`);
  if (reason === 'Waiting for the engine that wrote this change before repairing the review findings') {
    return waiting('Review repair is waiting for the engine that wrote the change.');
  }
  if (reason === 'Waiting for normal tickets to start first.') return waiting('Normal tickets take priority over this follow-up.');
  if (/^(Waiting for engine cooldown to expire|Engine rate limited; retrying automatically after cooldown)$|^[\w .-]+ hit its usage limit; Factory retries after /.test(reason)) {
    return waiting('The provider is cooling down. Factory checks again automatically.');
  }
  if (/^(Claude Code|Codex) quota is unavailable or stale;/.test(reason)) {
    return waiting('Conserve mode is waiting for a current provider capacity reading.');
  }
  if (/^(Claude Code|Codex) is already handling a Factory call$/.test(reason)) return waiting('The provider is handling another Factory call.');
  if (/^(Claude Code|Codex) (capacity reached|last reported capacity within|reached Factory's rolling)|^[\w.-]+ has [\d.]+% manual capacity remaining;/.test(reason)) {
    return waiting('The last provider capacity check deferred this work. Factory checks again automatically.');
  }
  return null;
}

const fresh = (at: number | undefined, now: number) => at != null && at <= now && now - at < 120_000;

function ticketDiagnosis(state: FactoryState, appId: string, repo: string, ticket: Ticket, now: number): HealthItem | null {
  const key = `${repo}#${ticket.number}`;
  const fixer = state.fixer;
  const mem = fixer?.memory[key] || {};
  if (ticket.closed || mem.cancelled || mem.outcomeRecorded || ticket.state === 'split') return null;

  const target: FactoryRoute = { tab: 'tickets', appId, number: ticket.number };
  const open = navigate(target, 'Review ticket');
  const job = fixer?.jobs.find((entry) => entry.repo === repo && entry.number === ticket.number);
  const ci = fixer?.ciStatus?.[key];
  const currentCi = ci && ci.pr === mem.pr && fresh(ci.at, now) && !ci.unknown ? ci : undefined;
  const pull = githubLink(repo, 'pull', mem.pr);
  const review = pull ? { kind: 'pull', url: pull, label: 'Review PR' } as const : open;
  const need = (reason: string, action = open, tried?: string): Diagnosis => ({ group: 'needs', reason, action, tried });
  const verify = (reason: string) => unknown(reason, ['Ticket state', 'Worker snapshot', 'Last queue or GitHub checks observation']);
  const hold = queueReason(mem, now);

  function diagnose(): Diagnosis {
    if (mem.cancelError) return need('Factory could not confirm cancellation.');
    if (mem.cancelRequested) return waiting('Factory is confirming cancellation.');
    if (mem.stallAlert) return need(mem.stallAlert.reason, mem.pr ? review : open);
    if (job) {
      const stage = mem.timeline?.slice().reverse().find((row) => row.local && row.endedAt == null);
      if (stage?.progressAt != null && now - stage.progressAt >= 300_000) {
        return need('The worker has reported no recent progress.', open, `Last reported stage: ${stage.stage}`);
      }
      return waiting(job.phase === 'local-checks' ? 'Factory is running local checks.' : 'A Factory worker is running.');
    }
    const action = mem.actionRequired;
    if (action) return need(action.reason, action.pr ? review : open, action.tried);
    if (ticket.state === 'drafting') return waiting('Factory is drafting this ticket.');
    if (ticket.state === 'new' || ticket.state === 'draft') {
      if (state.settings.autoApprove) return verify('Automatic approval is on. The reason this ticket is still unapproved is unknown.');
      return need('This ticket is waiting for approval.');
    }
    if (ticket.state === 'needsHelp') {
      if (mem.reportFailure) return need('Factory stopped after an unexpected error.', open, mem.reportFailure.operation);
      if (ticket.reason?.startsWith('The change is on branch ') && ticket.reason.includes(' still fails after one retry, so no PR was opened:')) {
        return need('Local checks failed and Factory stopped before opening a PR.', open, 'Factory retried the local checks once.');
      }
      if (mem.ciRetries && mem.handledSha && mem.handledSha === currentCi?.head && currentCi.state === 'failure') {
        return need('GitHub checks still fail.', open, 'Factory attempted a CI repair.');
      }
      return need('Factory marked this ticket as needing help.', open);
    }
    if (ticket.state === 'working') return verify('GitHub shows work in progress. The worker status is unknown.');
    if (fixer?.updateHeld) return waiting('Ticket work is waiting for the Factory update.');
    if (ticket.state === 'prOpen' && currentCi) {
      if (currentCi.notStarted || currentCi.state === 'none') return waiting('Waiting for GitHub checks to start.', 'Factory checked the PR head.');
      if (currentCi.state === 'pending') return waiting('Waiting for GitHub checks to finish.', 'Factory checked the PR head.');
    }
    if (state.settings.fixerPaused) return need('Ticket work is paused.', navigate({ tab: 'settings' }, 'Open settings to resume'));
    if (hold) return hold;
    if (/^Configured (attempt limit|output budget) \([\d.]+(?: tokens)?\) has been reached$/.test(mem.blockedReason || '')
        && (ticket.state === 'approved' || mem.reviewRepairStatus === 'review-pending')) {
      return need('This ticket reached its configured usage limit.');
    }
    if (ticket.state === 'approved') {
      if (fixer?.workerFull) return waiting('All Factory workers are occupied.');
      if (/^Duplicate of #\d+; not scheduling a second implementation$/.test(mem.blockedReason || '') && fresh(mem.blockedAt, now)) {
        return need('Factory skipped this ticket because it is marked as a duplicate.');
      }
      return verify('The current queue reason is unknown.');
    }
    if (mem.reviewRepairStatus === 'running') return verify('A review repair was recorded. Its worker status is unknown.');
    if (!currentCi) return verify('Current GitHub checks or PR head are unknown.');
    if (currentCi.state === 'failure') return waiting('GitHub checks failed. Factory checks whether it can repair them.', 'Factory checked the PR head.');
    if (currentCi.state !== 'success') return verify('Current GitHub checks are unknown.');
    const tried = 'Factory observed passing GitHub checks on this head.';
    if (currentCi.mergeable == null) return waiting('Waiting for GitHub to confirm whether the PR can merge.', tried);
    if (currentCi.mergeable === false) return mem.handledSha === currentCi.head
      ? need('Factory already handled the merge conflict on this head. The PR still cannot merge.', review, tried)
      : waiting('GitHub says the PR cannot merge. Factory checks whether it can reconcile it.', tried);
    if (mem.checkpointHead === currentCi.head && mem.reviewIncomplete) return need('The diff review was incomplete. This PR needs manual review.', review, tried);
    if (mem.reviewRepairStatus === 'review-pending' && mem.checkpointHead === currentCi.head) {
      return waiting('The implementation is saved. Factory checks again for a fresh review.', tried);
    }
    if (mem.blockedReason === 'The PR or ticket changed after Factory reviewed it; repair the review findings manually') {
      return need('The PR or ticket changed after the review. Review its current state.', review, tried);
    }
    if (mem.reviewedSha && mem.reviewedSha !== currentCi.head) return need('The recorded review covers an earlier head. Review the current diff.', review, tried);
    if (mem.reviewRepairStatus === 'manual' && mem.reviewedSha === currentCi.head) {
      return need(mem.reviewVerdict === 'concerns' ? 'The reviewer reported concerns that need a decision.' : 'Factory recorded a manual review hold.',
        review, 'Factory reviewed this head.');
    }
    if (!state.settings.autoMerge) return need('Auto-merge is off. This PR needs a decision.', review, tried);
    if (!state.settings.requireDiffReview) return need('Matching diff review is off. This PR needs manual review.', review, tried);
    if (mem.blockedReason === 'human approval required' && mem.reviewedSha === currentCi.head) {
      return need('Factory recorded a human approval requirement for this head.', review, tried);
    }
    if (mem.blockedReason === 'GitHub did not confirm the merge; manual verification required' && mem.reviewedSha === currentCi.head) {
      return need('GitHub did not confirm the merge. Check the PR on GitHub.', review, tried);
    }
    if (mem.reviewedSha === currentCi.head && mem.reviewVerdict === 'clean') {
      return { group: 'healthy', reason: 'GitHub checks passed and Factory recorded a clean review on this head.', tried };
    }
    return verify('The current review decision is unknown.');
  }

  return { id: `${appId}#${ticket.number}`, subject: `${state.apps.find((app) => app.id === appId)?.name} #${ticket.number} · ${ticket.title}`,
    ticket: target, pull, ...diagnose() };
}

const ORDER: Group[] = ['needs', 'waiting', 'unknown', 'healthy'];

export function diagnoseFactory(state: FactoryState, now: number) {
  const items: HealthItem[] = [];
  const updater = updaterDiagnosis(state);
  if (updater) items.push({ id: 'updater', subject: 'Factory updater', ...updater });
  const blocked = state.fixer?.factoryAlert;
  if (blocked) items.push({ id: 'factory', subject: 'Factory', group: 'needs', reason: blocked.request });
  for (const { from, to, message } of state.fixer?.codex?.notices || []) {
    items.push({ id: `codex:${from}>${to}`, subject: 'Codex model', group: 'healthy', reason: message,
      action: navigate({ tab: 'settings' }, 'Open settings') });
  }
  for (const app of state.apps) {
    if (!app.repo) continue;
    const source = state.tickets?.[app.id];
    if (!source || (source.error && !source.items.length)) {
      items.push({ id: app.id, subject: `${app.name} tickets`, ...unknown('Current ticket state is unavailable.', ['GitHub ticket snapshot']) });
    }
    for (const ticket of source?.items || []) {
      const item = ticketDiagnosis(state, app.id, app.repo, ticket, now);
      if (item) items.push(source?.error
        ? { ...item, ...unknown('GitHub ticket data could not be refreshed.', ['Last known ticket snapshot']), action: undefined, tried: undefined }
        : item);
    }
  }
  return {
    build: state.runningBuild,
    installed: state.updater?.health?.installed ?? null,
    checkedAt: checked(state.updater?.health?.checkedAt),
    items: items.sort((a, b) => ORDER.indexOf(a.group) - ORDER.indexOf(b.group)),
  };
}
