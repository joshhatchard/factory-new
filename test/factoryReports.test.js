const test = require('node:test');
const assert = require('node:assert/strict');
const { FactoryReports, recordableFailure } = require('../src/main/factoryReports');

const REPO = 'joshhatchard/factory-new';
const now = Date.parse('2026-12-31T00:10:00Z');
const row = { stage: 'coding', local: true, startedAt: now - 360_000, progressAt: now - 300_000, endedAt: null };
const source = { repo: 'example/project', number: 7, memory: { timeline: [row] }, workerLive: true };

function setup() {
  const issues = [];
  const writes = [];
  const gh = {
    listIssues: async (...args) => {
      assert.deepEqual(args, [REPO, '', 'all']);
      return issues;
    },
    createIssue: async (repo, fields) => {
      writes.push({ repo, ...fields });
      const issue = { number: issues.length + 20, ...fields };
      issues.push(issue);
      return issue;
    },
  };
  return { reports: new FactoryReports({ gh, version: '0.1.0' }), gh, issues, writes, owner: {} };
}

test('a preview writes nothing and only its owner can explicitly submit edited content as a draft', async () => {
  const { reports, writes, owner } = setup();
  const edited = { title: 'Stuck while coding a small fix', body: 'The coding stage stopped reporting progress.' };
  await assert.rejects(reports.submit(owner, { ...edited, confirmed: true }), /Preview and confirm/);
  const draft = await reports.preview(owner, source, now);
  const fields = { ...edited, id: draft.id };
  await assert.rejects(reports.submit(owner, { ...fields, confirmed: 'true' }), /Preview and confirm/);
  await assert.rejects(reports.submit({}, { ...fields, confirmed: true }), /Preview and confirm/);
  assert.deepEqual(writes, []);

  const submission = reports.submit(owner, { ...fields, confirmed: true, repo: source.repo, labels: ['factory:approved'] });
  await assert.rejects(reports.submit(owner, { ...fields, confirmed: true }), /already being submitted/);
  assert.equal((await submission).url, `https://github.com/${REPO}/issues/20`);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].repo, REPO);
  assert.equal(writes[0].title, edited.title);
  assert.ok(writes[0].body.startsWith(`${edited.body}\n\n`));
  assert.deepEqual(writes[0].labels, ['factory', 'factory:draft']);
  await assert.rejects(reports.submit(owner, { ...fields, confirmed: true }), /Preview and confirm/);
});

test('prefills diagnostics from bounded stage metadata without exposing raw private content', async () => {
  const { reports, owner } = setup();
  const message = 'GH_TOKEN=secret-key /Users/alice/private/.env unrelated source code';
  const timeline = Array.from({ length: 7 }, (_, i) => ({ ...row, detail: message, startedAt: row.startedAt + i }));
  timeline.push({ ...row, stage: message, detail: message });
  const error = new TypeError(message);
  const memory = { timeline, blockedReason: message, reportFailure: recordableFailure({ timeline }, error) };
  const draft = await reports.preview(owner, { ...source, memory, workerLive: false, title: message, body: message }, now);
  assert.match(draft.title, /internal error/);
  assert.match(draft.body, /Factory version: 0\.1\.0/);
  assert.match(draft.body, /example\/project#7/);
  assert.match(draft.body, /Observed behavior\nFactory hit an unexpected TypeError/);
  assert.match(draft.body, /Expected behavior/);
  assert.equal(draft.body.match(/^- .* — Coding/gm).length, 5);
  assert.doesNotMatch(JSON.stringify(draft), /GH_TOKEN|secret-key|Users\/alice|\.env|unrelated source code/);
});

test('suggests a matching past report even if closed and unlabelled', async () => {
  const { reports, issues, writes, owner } = setup();
  const clone = { ...source, memory: { timeline: [{ ...row, detail: 'Preparing a clean copy of the repo' }] } };
  const draft = await reports.preview(owner, clone, now);
  await reports.submit(owner, { ...draft, confirmed: true });
  Object.assign(issues[0], { labels: [], state: 'closed' });
  const otherStage = { ...clone, memory: { timeline: [{ ...clone.memory.timeline[0], stage: 'review' }] } };
  assert.equal((await reports.preview(owner, otherStage, now)).duplicate, null);
  const repeat = await reports.preview(owner, { ...clone, repo: 'example/other', number: 90 }, now);
  assert.deepEqual(repeat.duplicate, { number: 20, url: `https://github.com/${REPO}/issues/20` });
  assert.equal(writes.length, 1);
});

test('quiet reports match only the same known operation within a stage', async () => {
  const { reports, issues, writes, owner } = setup();
  const incident = (detail) => ({ ...source, memory: { timeline: [{ ...row, detail }] } });
  const clone = incident('Preparing a clean copy of the repo');
  const install = incident('Installing dependencies');
  const first = await reports.submit(owner, { ...await reports.preview(owner, clone, now), confirmed: true });
  const installDraft = await reports.preview(owner, install, now);
  assert.equal(installDraft.duplicate, null);
  assert.match(installDraft.body, /Operation: Installing dependencies/);
  const second = await reports.submit(owner, { ...installDraft, confirmed: true });
  issues.unshift({ number: 99, body: '<!-- factory-bug-report: quiet-stage/coding/generic legacy-id -->' });
  assert.deepEqual((await reports.preview(owner, clone, now)).duplicate, first);
  assert.deepEqual((await reports.preview(owner, install, now)).duplicate, second);
  assert.equal((await reports.preview(owner, source, now)).duplicate, null);

  const privateDetail = '/Users/alice/private';
  const unknown = incident(privateDetail);
  const draft = await reports.preview(owner, unknown, now);
  assert.equal(draft.duplicate, null);
  await reports.submit(owner, { ...draft, confirmed: true });
  assert.doesNotMatch(JSON.stringify([draft, writes.at(-1)]), /alice|private/);
  assert.equal((await reports.preview(owner, unknown, now)).duplicate, null);
});

test('a newer dependency failure does not hide the matching clone failure in the same stage', async () => {
  const { reports, issues, owner } = setup();
  const incident = (detail) => {
    const memory = { timeline: [{ ...row, detail, endedAt: now }] };
    memory.reportFailure = recordableFailure(memory, new Error('Private details'));
    return { ...source, memory, workerLive: false };
  };
  const clone = incident('Preparing a clean copy of the repo');
  const install = incident('Installing dependencies');
  const cloneDraft = await reports.preview(owner, clone, now);
  const first = await reports.submit(owner, { ...cloneDraft, confirmed: true });
  const installDraft = await reports.preview(owner, install, now);
  assert.equal(installDraft.duplicate, null);
  const second = await reports.submit(owner, { ...installDraft, confirmed: true });
  issues.reverse(); // GitHub lists newer reports first.

  assert.deepEqual((await reports.preview(owner, clone, now)).duplicate, first);
  assert.deepEqual((await reports.preview(owner, install, now)).duplicate, second);
  assert.equal((await reports.preview(owner, incident('/Users/alice/private'), now)).duplicate, null);
});

test('a lost submission response can be retried without opening a second issue', async () => {
  const { reports, gh, writes, owner } = setup();
  const createIssue = gh.createIssue;
  gh.createIssue = async (...args) => {
    await createIssue(...args);
    throw new Error('Connection lost');
  };
  const draft = await reports.preview(owner, source, now);
  await assert.rejects(reports.submit(owner, { ...draft, confirmed: true }), /Connection lost/);
  assert.equal((await reports.submit(owner, { ...draft, confirmed: true })).number, 20);
  assert.equal(writes.length, 1);
});

test('a quiet stage must be live, local, uncancelled, and beyond the timeline threshold', async () => {
  const { reports, owner, writes } = setup();
  await assert.rejects(reports.preview(owner, source, now - 1), /no internal error or quiet local stage/);
  await assert.rejects(reports.preview(owner, { ...source, workerLive: false }, now), /no internal error or quiet local stage/);
  await assert.rejects(reports.preview(owner, { ...source, memory: { ...source.memory, cancelRequested: true } }, now), /no internal error or quiet local stage/);
  await assert.rejects(reports.preview(owner, { ...source, memory: { timeline: [{ ...row, local: false, stage: 'ci' }] } }, now), /no internal error or quiet local stage/);
  const draft = await reports.preview(owner, source, now);
  assert.match(draft.body, /no local activity during coding for 5 minutes/);
  assert.deepEqual(writes, []);
});

test('updater reports require failed step evidence and match only the same app operation', async () => {
  const { reports, issues, writes, owner } = setup();
  const failure = { phase: 'failed', installed: '0.1.0', failure: {
    step: 'stage', code: 'step-failed', at: now, raw: 'GH_TOKEN=secret /Users/alice',
  } };
  await assert.rejects(reports.previewUpdater(owner, { ...failure, phase: 'staged' }), /No updater failure/);
  await assert.rejects(reports.previewUpdater(owner, { ...failure, failure: { step: 'secret', code: 'secret' } }), /No updater failure/);
  const draft = await reports.previewUpdater(owner, failure);
  assert.match(draft.body, /0\.1\.0/);
  assert.match(draft.body, /step-failed/);
  assert.match(draft.body, /2026-12-31T00:10:00.000Z/);
  assert.doesNotMatch(draft.body, /GH_TOKEN|alice|secret/);
  assert.deepEqual(writes, []);
  await assert.rejects(reports.submit(owner, { ...draft, confirmed: false }), /Preview and confirm/);
  const first = await reports.submit(owner, { ...draft, confirmed: true });
  issues.unshift({ number: -1, body: writes[0].body });
  assert.deepEqual((await reports.previewUpdater(owner, failure)).duplicate, first);
  assert.equal((await reports.previewUpdater(owner, { ...failure, failure: { ...failure.failure, step: 'check' } })).duplicate, null);
  const caused = await reports.previewUpdater(owner, { ...failure, failure: { ...failure.failure, route: 'local', cause: 'EACCES' } });
  assert.match(caused.body, /Update route: local\nCause: EACCES/);
  assert.equal(caused.duplicate, null);
  const unsafe = await reports.previewUpdater(owner, { ...failure, failure: { ...failure.failure, route: '/Users/alice', cause: '/Users/alice' } });
  assert.doesNotMatch(unsafe.body, /alice|Update route|Cause/);
});
