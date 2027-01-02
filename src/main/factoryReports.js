const { randomUUID } = require('node:crypto');
const labels = require('./labels');
const { VERSION } = require('../product');

const REPO = 'joshhatchard/factory-new';
const QUIET_MS = 5 * 60 * 1000; // The ticket timeline's quiet-stage threshold.
const STAGES = new Map([
  ['queued', 'Queued'], ['coding', 'Coding'], ['local-checks', 'Local checks'],
  ['publishing', 'Preparing PR'], ['pushing', 'Pushing to GitHub'],
  ['pr-opening', 'Opening PR'], ['pr', 'PR opened'], ['ci', 'GitHub CI'],
  ['review', 'Review'], ['repair', 'Repair'], ['completed', 'Completed'], ['cancelled', 'Cancelled'],
]);
const ERROR_TYPES = new Set(['TypeError', 'RangeError', 'ReferenceError', 'SyntaxError']);
const PR_POLL_OPERATION = 'Checking the open PR';
const RESOLVE_ENGINE_OPERATION = 'Resolving the coding engine';
const CHECK_TICKET_OPERATION = 'Checking the ticket before work';
const ENGINE_OPERATIONS = new Map([
  ['plan', 'Creating a bounded implementation plan'], ['fix', 'Implementing the ticket'],
  ['ci-repair', 'Repairing GitHub checks'], ['retry', 'Repairing local checks'],
  ['review-repair', 'Repairing review findings'], ['review', 'Reviewing the diff'],
]);
// Only fixed Factory operations can identify an incident. Timeline details
// can also contain engine names or other project data.
const OPERATIONS = new Set([
  'Starting', 'Preparing a clean copy of the repo', 'Installing dependencies',
  'Running local checks', 'Running local checks again',
  'Committing changes', 'Pushing changes to GitHub', 'Opening a pull request', 'Verifying the saved change',
  'Preparing the PR branch', 'Reconciling the PR branch', 'Verifying the reconciled change', PR_POLL_OPERATION,
  RESOLVE_ENGINE_OPERATION, CHECK_TICKET_OPERATION, ...ENGINE_OPERATIONS.values(),
]);

function reportIncident(memory, workerLive, now) {
  if (memory?.cancelRequested || memory?.cancelled || memory?.outcomeRecorded) return null;
  const timeline = memory?.timeline || [];
  if (memory?.reportFailure) {
    const { stage, type, operation } = memory.reportFailure;
    return {
      kind: 'internal-error', stage: STAGES.has(stage) ? stage : null, type: ERROR_TYPES.has(type) ? type : null,
      operation: OPERATIONS.has(operation) ? operation : null,
    };
  }
  const quiet = workerLive && timeline.findLast((row) => row.local && row.endedAt == null
    && Number.isFinite(row.progressAt) && now - row.progressAt >= QUIET_MS);
  return quiet ? {
    kind: 'quiet-stage', stage: STAGES.has(quiet.stage) ? quiet.stage : null, quietAt: quiet.progressAt,
    operation: OPERATIONS.has(quiet.detail) ? quiet.detail : null,
  } : null;
}

function recordableFailure(memory, error, context) {
  const row = memory?.timeline?.findLast((row) => row.local || ['pushing', 'pr-opening'].includes(row.stage));
  const stage = context?.stage ?? row?.stage;
  const operation = context?.operation ?? ENGINE_OPERATIONS.get(context?.engineOperation) ?? row?.detail;
  return {
    stage: STAGES.has(stage) ? stage : null, type: ERROR_TYPES.has(error?.name) ? error.name : null,
    ...(OPERATIONS.has(operation) ? { operation } : {}),
  };
}

const validNumber = (number) => Number.isSafeInteger(number) && number > 0;
const issueLink = (number) => {
  if (!validNumber(number)) throw new Error('GitHub did not confirm a valid Factory ticket.');
  return { number, url: `https://github.com/${REPO}/issues/${number}` };
};
const UPDATE_STEPS = new Map([
  ['installed-build', 'Reading the installed build'], ['check', 'Checking for updates'],
  ['stage', 'Preparing the candidate'], ['handoff', 'Handing off the update'], ['install', 'Installing the update'],
]);
const UPDATE_CODES = new Set(['step-failed', 'handoff-pending', 'install-blocked']);
const UPDATE_ROUTES = new Set(['local', 'release']);
const UPDATE_CAUSE = /^(unknown-revision|exit \d{1,3}|[A-Z][A-Z0-9_]{1,24})$/;

class FactoryReports {
  constructor({ gh, version }) {
    Object.assign(this, { gh, version });
    this.drafts = new WeakMap();
  }

  async preview(owner, { repo, number, memory, workerLive }, now = Date.now()) {
    if (!/^[a-z\d][a-z\d-]*\/[\w.-]+$/i.test(repo || '') || !Number.isSafeInteger(number) || number < 1) {
      throw new Error('Choose a valid affected ticket.');
    }
    const incident = reportIncident(memory, workerLive, now);
    if (!incident) throw new Error('Factory has no internal error or quiet local stage to report for this ticket.');
    if (this.drafts.get(owner)?.submitting) throw new Error('A Factory ticket is already being submitted.');

    const { kind, stage, type, quietAt, operation } = incident;
    const stageName = STAGES.get(stage);
    const title = `Factory ${quietAt == null ? 'internal error' : 'may be stalled'}${stageName ? ` during ${stageName.toLowerCase()}` : ''}`;
    const location = stageName ? ` during ${stageName.toLowerCase()}` : '';
    const observed = quietAt == null
      ? `Factory hit an unexpected ${type || 'error'}${location}.`
      : `Factory reported no local activity${location} for ${Math.floor((now - quietAt) / 60_000)} minutes.`;
    // Build from known stage names and times. Raw messages, project logs,
    // paths, screenshots and issue text can contain arbitrary private data.
    const timeline = (memory.timeline || []).filter((row) => STAGES.has(row.stage) && Number.isFinite(row.startedAt))
      .slice(-5).map((row) => `- ${new Date(row.startedAt).toISOString()} — ${STAGES.get(row.stage)}`
        + (row.progressAt != null && Number.isFinite(row.progressAt) ? ` (last progress ${new Date(row.progressAt).toISOString()})` : ''));
    const body = [
      `Factory version: ${this.version}\nAffected repository and ticket: \`${repo}#${number}\``,
      `### Observed behavior\n${observed}${operation ? `\n\nOperation: ${operation}` : ''}`,
      '### Expected behavior\nFactory should finish the stage or stop with an actionable status.',
      ...(timeline.length ? [`### Ticket timeline (UTC)\n${timeline.join('\n')}`] : []),
    ].join('\n\n');

    const operationKey = operation?.toLowerCase().replaceAll(' ', '-') || 'unknown';
    const signature = `<!-- factory-bug-report: ${kind}/${stage || 'unknown'}/${type || 'generic'}/${operationKey} `;
    return this.prepare(owner, { title, body, signature, match: !!operation });
  }

  async previewUpdater(owner, health) {
    const { step, code, at, route, cause } = health?.failure || {};
    if (health?.phase !== 'failed' || !UPDATE_STEPS.has(step) || !UPDATE_CODES.has(code)) {
      throw new Error('No updater failure is available to report.');
    }
    const build = health.installed;
    const knownCause = typeof cause === 'string' && UPDATE_CAUSE.test(cause) ? cause : null;
    const details = [
      ...(typeof this.version === 'string' && VERSION.test(this.version) ? [`Factory version: ${this.version}`] : []),
      ...(typeof build === 'string' && (VERSION.test(build) || /^[a-f0-9]{40}$/.test(build)) ? [`Installed build: ${build}`] : []),
      `Failed step: ${UPDATE_STEPS.get(step)}`,
      `Reason code: ${code}`,
      ...(UPDATE_ROUTES.has(route) ? [`Update route: ${route}`] : []),
      ...(knownCause ? [`Cause: ${knownCause}`] : []),
      ...(Number.isSafeInteger(at) && at > 0 && at <= 8.64e15 ? [`Observed at (UTC): ${new Date(at).toISOString()}`] : []),
    ];
    return this.prepare(owner, {
      title: `Factory updater failure: ${UPDATE_STEPS.get(step)}`,
      body: details.join('\n') + '\n\n### What did you observe?\n',
      signature: `<!-- factory-bug-report: factory-app/updater/${step}/${code}${knownCause ? `/${knownCause}` : ''} `,
      match: true,
    });
  }

  async prepare(owner, { title, body, signature, match }) {
    if (this.drafts.get(owner)?.submitting) throw new Error('A Factory ticket is already being submitted.');
    const id = randomUUID();
    this.drafts.set(owner, { id, signature });
    let duplicate = null;
    let lookupFailed = false;
    // An incident without a known operation is too broad to match.
    if (match) {
      try {
        // GitHub can omit requested labels when a reporter lacks write access.
        const issues = await this.gh.listIssues(REPO, '', 'all');
        const match = issues.find((issue) => validNumber(issue.number) && typeof issue.body === 'string' && issue.body.includes(signature));
        if (match) duplicate = issueLink(match.number);
      } catch {
        lookupFailed = true;
      }
    }
    return { id, repo: REPO, title, body, duplicate, lookupFailed };
  }

  async submit(owner, { id, confirmed, title, body } = {}) {
    const draft = this.drafts.get(owner);
    if (confirmed !== true || !draft || draft.id !== id) throw new Error('Preview and confirm the Factory ticket before submitting.');
    if (draft.submitting) throw new Error('This Factory ticket is already being submitted.');
    if (typeof title !== 'string' || !title.trim() || typeof body !== 'string' || !body.trim()) {
      throw new Error('Enter a title and description for the Factory ticket.');
    }
    const marker = `${draft.signature}${id} -->`;
    draft.submitting = true;
    try {
      // A lost create response is ambiguous. Look for this submission before retrying.
      const existing = draft.attempted && (await this.gh.listIssues(REPO, '', 'all'))
        .find((issue) => issue.body?.includes(marker));
      draft.attempted = true;
      const issue = existing || await this.gh.createIssue(REPO, {
        title: title.trim(), body: `${body.trim()}\n\n${marker}`, labels: labels.withState([], 'draft'),
      });
      const link = issueLink(issue?.number);
      this.drafts.delete(owner);
      return link;
    } finally {
      draft.submitting = false;
    }
  }
}

module.exports = { FactoryReports, PR_POLL_OPERATION, RESOLVE_ENGINE_OPERATION, CHECK_TICKET_OPERATION, recordableFailure };
