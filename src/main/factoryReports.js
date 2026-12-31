const { randomUUID } = require('node:crypto');
const labels = require('./labels');

const REPO = 'joshhatchard/factory-new';
const QUIET_MS = 5 * 60 * 1000; // The ticket timeline's quiet-stage threshold.
const STAGES = new Map([
  ['queued', 'Queued'], ['coding', 'Coding'], ['local-checks', 'Local checks'],
  ['publishing', 'Preparing PR'], ['pushing', 'Pushing to GitHub'],
  ['pr-opening', 'Opening PR'], ['pr', 'PR opened'], ['ci', 'GitHub CI'],
  ['review', 'Review'], ['repair', 'Repair'], ['completed', 'Completed'], ['cancelled', 'Cancelled'],
]);
const ERROR_TYPES = new Set(['TypeError', 'RangeError', 'ReferenceError', 'SyntaxError']);

function reportIncident(memory, workerLive, now) {
  if (memory?.cancelRequested || memory?.cancelled || memory?.outcomeRecorded) return null;
  const timeline = memory?.timeline || [];
  if (memory?.reportFailure) {
    const { stage, type } = memory.reportFailure;
    return { kind: 'internal-error', stage: STAGES.has(stage) ? stage : null, type: ERROR_TYPES.has(type) ? type : null };
  }
  const quiet = workerLive && timeline.findLast((row) => row.local && row.endedAt == null
    && Number.isFinite(row.progressAt) && now - row.progressAt >= QUIET_MS);
  return quiet ? { kind: 'quiet-stage', stage: STAGES.has(quiet.stage) ? quiet.stage : null, quietAt: quiet.progressAt } : null;
}

function recordableFailure(memory, error) {
  const stage = memory?.timeline?.findLast((row) => row.local || ['pushing', 'pr-opening'].includes(row.stage))?.stage;
  return { stage: STAGES.has(stage) ? stage : null, type: ERROR_TYPES.has(error?.name) ? error.name : null };
}

const issueLink = (number) => ({ number, url: `https://github.com/${REPO}/issues/${number}` });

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

    const { kind, stage, type, quietAt } = incident;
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
      `### Observed behavior\n${observed}`,
      '### Expected behavior\nFactory should finish the stage or stop with an actionable status.',
      ...(timeline.length ? [`### Ticket timeline (UTC)\n${timeline.join('\n')}`] : []),
    ].join('\n\n');

    const id = randomUUID();
    const signature = `<!-- factory-bug-report: ${kind}/${stage || 'unknown'}/${type || 'generic'} `;
    this.drafts.set(owner, { id, signature });
    let duplicate = null;
    let lookupFailed = false;
    try {
      // GitHub can omit requested labels when a reporter lacks write access.
      const issues = await this.gh.listIssues(REPO, '', 'all');
      const match = issues.find((issue) => Number.isSafeInteger(issue.number) && issue.body?.includes(signature));
      if (match) duplicate = issueLink(match.number);
    } catch {
      lookupFailed = true;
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
      this.drafts.delete(owner);
      return issueLink(issue.number);
    } finally {
      draft.submitting = false;
    }
  }
}

module.exports = { FactoryReports, recordableFailure };
