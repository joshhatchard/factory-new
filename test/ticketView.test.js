const { test, before } = require('node:test');
const assert = require('node:assert');

let ticketView, buildList, needsYouCount, usageSummary, parseMarkdown, toAccelerator, wholeNumber, optionalPercent;
before(async () => {
  ({ ticketView, buildList, needsYouCount, usageSummary } = await import('../ui/lib/ticket-view.ts'));
  ({ parseMarkdown } = await import('../ui/lib/markdown.ts'));
  ({ toAccelerator } = await import('../ui/lib/accelerator.ts'));
  ({ wholeNumber, optionalPercent } = await import('../ui/lib/parse.ts'));
});

const repo = 'me/app';
const ticket = (patch = {}) => ({ number: 7, title: 'Fix it', body: '', url: 'https://github.com/me/app/issues/7', state: 'approved', engine: null, labels: ['factory'], updatedAt: '2026-01-01T00:00:00Z', closed: false, ...patch });
const settings = (patch = {}) => ({ autoMerge: true, requireDiffReview: true, fixerPaused: false, defaultEngine: 'claude', ticketAttemptLimit: 5, ticketOutputBudget: 20000, ...patch });
const view = (t, ctx = {}) => ticketView(ticket(t), { appId: 'a', repo, settings: settings(), jobs: [], cooldowns: {}, ...ctx });
const ids = (v) => v.actions.map((a) => a.id);
const open = (memory = {}) => ({ pr: 12, checkpointHead: 'abc', ...memory });

test('draft and new tickets need approval', () => {
  for (const state of ['draft', 'new']) {
    const v = view({ state });
    assert.equal(v.group, 'needs');
    assert.deepEqual(ids(v), ['approve']);
    assert.deepEqual(v.tools, { edit: true, tidy: true, close: true });
  }
});

test('a stopped ticket can be run again and shows why in plain words', () => {
  const v = view({ state: 'needsHelp', reason: 'It broke.\n\nWhat you can do: click **Try again** in Factory.' });
  assert.equal(v.group, 'needs');
  assert.deepEqual(ids(v), ['run-again']);
  assert.match(v.notes, /\*\*Run again\*\*/);
  assert.doesNotMatch(v.notes, /Try again/);
});

test('a stopped ticket with a PR also links to it', () => {
  const v = view({ state: 'needsHelp' }, { memory: open() });
  assert.deepEqual(ids(v), ['run-again', 'open-pr']);
  assert.equal(v.prUrl, 'https://github.com/me/app/pull/12');
});

test('attempt and output limits need the user', () => {
  for (const blockedReason of ['Configured attempt limit (5) has been reached', 'Configured output budget (20000 tokens) has been reached']) {
    const v = view({}, { memory: { blockedReason } });
    assert.equal(v.group, 'needs');
    assert.deepEqual(ids(v), ['run-again']);
    assert.match(v.detail, /fresh allowance/);
  }
});

test('cooldown, dependency and overlap wait in the queue by themselves', () => {
  const cases = [
    ['claude hit its usage limit; Factory retries after Sun, 12:33 AM', /cooldown/i],
    ['Waiting for engine cooldown to expire', /cooldown/i],
    ['Engine rate limited; retrying automatically after cooldown', /cooldown/i],
    ['Codex is already handling a Factory call', /Codex is already handling/],
    ['Depends on #4 to be completed', /#4/],
    ['Waiting for overlapping or unknown file scope to finish', /another ticket/i],
    ['Waiting for #33 because file scopes are overlapping', /#33.*overlapping/i],
    ['Waiting for #33 because PR #42 changed while verifying its file scope', /#33.*#42 changed/i],
  ];
  for (const [blockedReason, row] of cases) {
    const v = view({}, { memory: { blockedReason, blockedAt: Date.now() } });
    assert.equal(v.group, 'queued', blockedReason);
    assert.match(v.reason, row);
    assert.deepEqual(v.actions, []);
  }
});

test('the routed provider cooldown uses a known retry time and clears on the next scheduling check', () => {
  const memory = { blockedReason: 'Waiting for engine cooldown to expire', blockedAt: Date.now(), blockedEngine: 'codex' };
  const until = new Date(Date.now() + 86_400_000).setHours(0, 33, 0, 0);
  const v = view({}, { memory, cooldowns: { codex: until } });
  assert.match(v.detail, /automatically after/);
  assert.doesNotMatch(v.detail, /unknown/);
  assert.match(view({}, { memory, cooldowns: { codex: Date.now() - 1 } }).detail, /Reset time is unknown/);
  assert.match(view({}, { cooldowns: { codex: until } }).headline, /next scheduling check/);
});

test('the queue explains a busy worker and clears the reason when a slot opens', () => {
  const memory = { blockedReason: 'Waiting for a Factory worker to become available', blockedAt: Date.now() };
  const waiting = view({}, { memory, workerFull: true });
  assert.equal(waiting.summary, waiting.headline);
  assert.match(waiting.headline, /worker to become available/);
  assert.match(waiting.detail, /automatically/);
  assert.deepEqual(ids(waiting), []);
  assert.match(view({}, { memory, workerFull: false }).headline, /next scheduling check/);
});

test('dependency and quota waits label unavailable or outdated information', () => {
  for (const [blockedReason, label] of [
    ['Depends on #4 to be completed (unknown)', /#4 is unknown/],
    ['Depends on #4 to be completed (cancelled)', /#4 was cancelled/],
    ['Codex quota is unavailable or stale; conserve mode is waiting for a capacity reading', /unavailable or stale/],
  ]) {
    const v = view({}, { memory: { blockedReason, blockedAt: Date.now() } });
    assert.match(v.headline, label);
    assert.deepEqual(ids(v), []);
  }
  const stale = view({}, { memory: { blockedReason: 'Depends on #4 to be completed', blockedAt: Date.now() - 180_000 } });
  assert.match(stale.headline, /stale/);
});

test('local checks are a wait only while the active worker reports that phase', () => {
  const job = { repo, number: 7, phase: 'local-checks', step: 'Running local checks' };
  const waiting = view({}, { jobs: [job] });
  assert.match(waiting.summary, /local checks/);
  assert.match(waiting.detail, /automatically/);
  assert.deepEqual(ids(waiting), []);
  assert.equal(view({}, { jobs: [{ ...job, phase: null, step: 'Committing and pushing' }] }).waiting, false);
});

test('paused fixing offers to resume', () => {
  const v = view({}, { settings: settings({ fixerPaused: true }) });
  assert.equal(v.group, 'queued');
  assert.deepEqual(ids(v), ['resume']);
});

test('duplicates and the capacity reserve need the user', () => {
  assert.equal(view({}, { memory: { blockedReason: 'Duplicate of #3; not scheduling a second implementation' } }).group, 'needs');
  const v = view({}, { memory: { blockedReason: "claude has 5% manual capacity remaining; Factory preserves the 15% reserve", blockedAt: Date.now() } });
  assert.equal(v.group, 'needs');
  assert.deepEqual(ids(v), ['open-settings']);
});

test('a live job wins over every other state and shows its step', () => {
  const jobs = [{ appId: 'a', repo, number: 7, engine: 'Claude Code', step: 'Running checks' }];
  for (const state of ['approved', 'needsHelp', 'prOpen', 'working']) {
    const v = view({ state }, { jobs, memory: open({ reviewVerdict: 'concerns' }) });
    assert.equal(v.group, 'working');
    assert.equal(v.reason, 'Running checks');
    assert.ok(!ids(v).includes('merge-anyway'));
    assert.equal(v.tools.edit, false);
  }
  assert.equal(view({ state: 'drafting' }).group, 'working');
});

test('a job for the same number in another repo is ignored', () => {
  assert.equal(view({}, { jobs: [{ appId: 'b', repo: 'me/other', number: 7, step: 'x' }] }).group, 'queued');
});

test('held PRs offer fix again, merge anyway and the PR', () => {
  const concerns = { reviewVerdict: 'concerns', reviewOutcome: '- bug', reviewRepairStatus: 'manual' };
  const v = view({ state: 'prOpen' }, { memory: open(concerns) });
  assert.equal(v.group, 'needs');
  assert.deepEqual(ids(v), ['fix-again', 'merge-anyway', 'open-pr']);
  assert.equal(v.notes, '- bug');
  const noVerdict = view({ state: 'prOpen' }, { memory: open({ reviewRepairStatus: 'manual', blockedReason: 'The fresh review did not complete; review the PR manually' }) });
  assert.equal(noVerdict.group, 'needs');
});

test('held blockers show the reason and recommend a targeted repair', () => {
  const reason = 'The fresh review found new blockers. Repairing the review findings needs 2 more paid calls, over the limit of 5.';
  const v = view({ state: 'prOpen' }, { memory: open({
    reviewVerdict: 'concerns', reviewRepairStatus: 'manual', blockedReason: reason,
  }) });
  assert.match(v.headline, /new blockers/);
  assert.match(v.headline, /2 more AI calls/);
  assert.match(v.detail, /targeted repair/);
  assert.deepEqual(v.actions.filter((a) => a.primary).map((a) => a.id), ['fix-again']);
  assert.doesNotMatch(v.detail, /merge/i);
});

test('a repair that is running or waiting for review is in review', () => {
  for (const reviewRepairStatus of ['running', 'review-pending']) {
    const v = view({ state: 'prOpen' }, { memory: open({ reviewVerdict: 'concerns', reviewOutcome: '- bug', reviewRepairStatus }) });
    assert.equal(v.group, 'review');
    assert.deepEqual(ids(v), reviewRepairStatus === 'running' ? ['open-pr'] : []);
  }
});

test('fresh concerns are sent back to the worker without the user', () => {
  const memory = open({ reviewVerdict: 'concerns', reviewOutcome: '- bug', blockedReason: 'Waiting for the engine that wrote this change before repairing the review findings', blockedAt: Date.now() });
  const v = view({ state: 'prOpen' }, { memory });
  assert.equal(v.group, 'review');
  assert.match(v.headline, /Waiting for the engine/);
  assert.match(v.detail, /automatically/);
});

test('concerns that no repair will ever pick up are held', () => {
  const base = { reviewVerdict: 'concerns', reviewOutcome: '- bug' };
  const limit = view({ state: 'prOpen' }, { memory: open({ ...base, blockedReason: 'Repairing the review findings needs 2 more paid calls, over the limit of 5' }) });
  assert.equal(limit.group, 'needs');
  assert.doesNotMatch(limit.detail, /paid/);
  assert.equal(view({ state: 'prOpen' }, { memory: open({ ...base, reviewHighRisk: true }) }).group, 'needs');
  assert.equal(view({ state: 'prOpen' }, { memory: open(base), settings: settings({ requireDiffReview: false }) }).group, 'needs');
});

test('a waiting fresh review that spent its extra call needs the user', () => {
  const v = view({ state: 'prOpen' }, { memory: open({ reviewRepairStatus: 'review-pending', extraReviewHeads: ['abc'], blockedReason: 'Review findings repaired; fresh review is waiting: Configured attempt limit (5) has been reached' }) });
  assert.equal(v.group, 'needs');
  assert.ok(ids(v).includes('fix-again'));
});

test('merges Factory will never do by itself need the user', () => {
  for (const blockedReason of ['No GitHub checks were reported; manual merge required', 'human approval required', 'diff has not been reviewed at this head']) {
    const v = view({ state: 'prOpen' }, { memory: open({ blockedReason }) });
    assert.equal(v.group, 'needs', blockedReason);
    assert.ok(ids(v).includes('open-pr'));
  }
});

test('a clean review waits to merge, or for the user when auto-merge is off', () => {
  const memory = open({ reviewVerdict: 'clean', reviewedSha: 'abc' });
  assert.equal(view({ state: 'prOpen' }, { memory }).group, 'review');
  const off = view({ state: 'prOpen' }, { memory, settings: settings({ autoMerge: false }) });
  assert.match(off.headline, /ready for you to merge/i);
  assert.deepEqual(ids(off), ['open-pr']);
});

test('closed, merged and split tickets are done', () => {
  assert.equal(view({ closed: true }).status, 'Closed');
  assert.equal(view({ closed: true }, { memory: { outcome: 'merged', outcomeRecorded: true } }).status, 'Merged');
  assert.equal(view({ state: 'prOpen' }, { memory: open({ outcomeRecorded: true, outcome: 'merged' }) }).group, 'done');
  assert.equal(view({ state: 'split' }).group, 'done');
  assert.deepEqual(view({ closed: true }).tools, { edit: false, tidy: false, close: false });
});

test('unknown usage is never shown as zero', () => {
  const none = usageSummary(undefined, { extraAttempts: 2 }, settings());
  assert.equal(none.calls.used, null);
  assert.equal(none.calls.limit, 7);
  assert.equal(none.output.used, null);
  const some = usageSummary({ paidAttempts: 3, retries: 1, totals: { outputTokens: null, inputTokens: 10, cacheReadTokens: null }, limits: { attempts: 5, output: 0 } });
  assert.equal(some.calls.used, 3);
  assert.equal(some.output.used, null);
  assert.equal(some.output.limit, 0);
});

test('the list is grouped in order, with pending tickets under working', () => {
  const state = {
    apps: [{ id: 'a', repo, engine: null }],
    settings: settings(),
    tickets: { a: { items: [
      ticket({ number: 1, closed: true, updatedAt: '2026-01-01T00:00:00Z' }),
      ticket({ number: 2, closed: true, updatedAt: '2026-02-01T00:00:00Z' }),
      ticket({ number: 3 }),
      ticket({ number: 4, state: 'draft' }),
    ] } },
    pendingTickets: [{ id: 'p1', appId: 'a', title: 'New one', step: 'Filing' }, { id: 'p2', appId: 'b', title: 'Other', step: 'Filing' }],
    fixer: { jobs: [], memory: {}, usage: {}, cooldowns: {} },
  };
  const groups = buildList(state, 'a');
  assert.deepEqual(groups.map((g) => g.id), ['needs', 'working', 'queued', 'done']);
  assert.deepEqual(groups[1].pending.map((p) => p.id), ['p1']);
  assert.deepEqual(groups[3].rows.map((r) => r.number), [2, 1]);
  assert.equal(needsYouCount(state, 'a'), 1);
});

test('markdown-lite keeps markup as text and reads blocks', () => {
  const blocks = parseMarkdown('## Title\n\n**bold** `x` <img onerror=1>\n\n- [ ] one\n- two\n\n```js\n<b>\n```\n<!-- factory-meta {} -->');
  assert.deepEqual(blocks.map((b) => b.type), ['heading', 'paragraph', 'list', 'code']);
  assert.deepEqual(blocks[1].lines[0].map((s) => s.type), ['bold', 'text', 'code', 'text']);
  assert.equal(blocks[1].lines[0][3].text, ' <img onerror=1>');
  assert.equal(blocks[2].items.length, 2);
  assert.equal(blocks[3].text, '<b>');
});

test('markdown-lite reads code inside bold', () => {
  const [block] = parseMarkdown('**Bug (`a.ts:1`)**: text');
  assert.deepEqual(block.lines[0], [
    { type: 'bold', spans: [{ type: 'text', text: 'Bug (' }, { type: 'code', text: 'a.ts:1' }, { type: 'text', text: ')' }] },
    { type: 'text', text: ': text' },
  ]);
});

test('markdown-lite reads links and images as links', () => {
  const [block] = parseMarkdown('![Screenshot](https://github.com/me/app/x.png)');
  assert.deepEqual(block.lines[0][0], { type: 'link', text: 'Screenshot', url: 'https://github.com/me/app/x.png' });
});

test('a typed number that is not valid is refused, never saved as NaN', () => {
  for (const raw of ['', ' ', 'abc', '14', '15.5', 'Infinity']) assert.ok(wholeNumber(15)(raw).error, raw);
  assert.deepEqual(wholeNumber(15)(' 60 '), { value: 60 });
  assert.ok(wholeNumber(0, 100)('101').error);
  assert.deepEqual(optionalPercent(''), { value: '' });
  assert.deepEqual(optionalPercent('0'), { value: 0 });
  assert.ok(optionalPercent('lots').error);
});

test('a shortcut needs a real modifier unless it is a function key', () => {
  const press = (code, mods = {}) => toAccelerator({ code, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mods });
  assert.equal(press('KeyF', { ctrlKey: true, altKey: true }), 'Control+Alt+F');
  assert.equal(press('Period', { metaKey: true, shiftKey: true }), 'Command+Shift+.');
  assert.equal(press('F5'), 'F5');
  assert.equal(press('KeyF'), null);
  assert.equal(press('KeyF', { shiftKey: true }), null);
  assert.equal(press('Enter', { metaKey: true }), null);
});

test('Run review is primary only after the extra review for this head has been spent', () => {
  const pending = { reviewRepairStatus: 'review-pending', blockedReason: 'Configured attempt limit (5) has been reached' };
  const v = view({ state: 'prOpen' }, { memory: open({ ...pending, extraReviewHeads: ['abc'] }) });
  assert.deepEqual(ids(v), ['run-review', 'fix-again', 'merge-anyway', 'open-pr']);
  assert.match(v.headline, /fix is finished/i);
  assert.match(v.headline + v.detail, /only the review/i);
  for (const patch of [{ extraReviewHeads: ['old'] }, { extraReviewHeads: ['abc'], reviewRepairStatus: 'manual' }, { extraReviewHeads: ['abc'], blockedReason: 'Waiting for engine cooldown' }]) {
    assert.ok(!ids(view({ state: 'prOpen' }, { memory: open({ ...pending, ...patch }) })).includes('run-review'));
  }
});

test('Run review invokes Fix again with no note argument', async () => {
  const { runReview } = await import('../ui/lib/ticket-view.ts');
  const calls = [];
  const result = await runReview({ invoke: async (...args) => { calls.push(args); return { error: 'Please wait.' }; } }, 'a', 7);
  assert.deepEqual(calls, [['fixer:fix-again', 'a', 7]]);
  assert.deepEqual(result, { error: 'Please wait.' });
});

test('the ticket and PR numbers stay distinct and Fix again is the sole primary action', () => {
  const explanation = 'A reviewer found a real bug the repair did not fix. Fix again recommended.';
  const v = view({ state: 'prOpen', number: 104 }, { memory: open({
    pr: 109, reviewRepairStatus: 'manual', reviewVerdict: 'concerns', blockedReason: explanation,
  }) });
  assert.equal(v.number, 104);
  assert.equal(v.prNumber, 109);
  assert.equal(v.prUrl, 'https://github.com/me/app/pull/109');
  assert.equal(v.summary, 'The automatic repair round limit was reached. The review still has findings.');
  assert.deepEqual(v.actions.filter((action) => action.primary).map((action) => action.id), ['fix-again']);
  assert.ok(v.actions.some((action) => action.id === 'merge-anyway' && !action.primary));
});

test('GitHub CI moves from queued to running to passed and labels stale observations', () => {
  const memory = open({
    reviewVerdict: 'clean', reviewedSha: 'abc', ciWait: { head: 'abc', since: Date.now() - 14 * 60_000 },
  });
  const ci = { pr: 12, head: 'abc', at: Date.now(), state: 'pending', notStarted: true };
  const pr = (patch) => view({ state: 'prOpen' }, { memory, ci: { ...ci, ...patch } });
  const v = pr();
  assert.equal(v.group, 'review');
  assert.equal(v.summary, 'Waiting for GitHub CI to start (14 min).');
  assert.deepEqual(ids(v), []);
  assert.match(pr({ notStarted: false }).summary, /finish/);
  assert.match(pr({ state: 'success', notStarted: false }).summary, /passed/);
  assert.match(pr({ unknown: true }).summary, /unknown/);
  const capped = pr({ state: 'failure', notStarted: false, blocked: { blockedReason: 'Configured attempt limit (5) has been reached' } });
  assert.match(capped.summary, /reached its limit/);
  assert.deepEqual(ids(capped), ['open-settings']);
  assert.match(pr({ at: Date.now() - 180_000 }).summary, /stale/);
});

test('tickets display the updater wait only while it is holding the scheduler', () => {
  const { updateWait } = require('../src/main/updater');
  const wait = updateWait('staged', ['Notes'], false);
  const v = view({}, { updateHeld: true, updateWait: wait });
  assert.equal(v.summary, wait.headline);
  assert.equal(v.detail, wait.detail);
  assert.deepEqual(ids(v), []);
  assert.match(view({}, { updateHeld: false, updateWait: wait }).headline, /scheduling check/);
});

test('a merged ticket keeps both numbers and displays the daily follow-up limit note', () => {
  const v = view({ closed: true }, { memory: open({
    outcomeRecorded: true, followUp: { commentOnly: 'The daily follow-up limit was reached.' },
  }) });
  assert.equal(v.group, 'done');
  assert.equal(v.prNumber, 12);
  assert.match(v.summary, /daily follow-up limit/);
  assert.match(v.detail, /daily follow-up limit/);
});

test('cancellation shows progress, a safe retry, and closed history after refresh', () => {
  const memory = { cancelRequested: true };
  const jobs = [{ repo, number: 7, step: 'Codex is fixing it' }];
  assert.equal(view({ state: 'working' }, { jobs, memory }).status, 'Cancelling');
  const failed = view({}, { jobs, memory: { ...memory, cancelError: 'Worker stop timed out.' } });
  assert.equal(failed.status, 'Cancellation unconfirmed');
  assert.deepEqual(ids(failed), ['retry-cancellation']);
  const refreshed = view({ closed: true, state: 'working' }, { memory });
  assert.equal(refreshed.group, 'done');
  assert.equal(refreshed.status, 'Cancelled');
});

test('timeline flags only live local inactivity and freezes ended stages', async () => {
  const { timelineRows } = await import('../ui/lib/ticket-timeline.ts');
  const start = Date.parse('2026-01-01T00:00:00Z');
  const now = start + 600_000;
  const stage = { startedAt: start, progressAt: start, endedAt: null };
  const memory = { timeline: [
    { ...stage, stage: 'queued' },
    { ...stage, stage: 'ci', detail: 'Waiting for GitHub checks to start' },
    { ...stage, stage: 'local-checks', local: true },
  ] };
  assert.deepEqual(timelineRows(memory, true, now).map((row) => row.quiet), [false, false, true]);
  assert.ok(timelineRows(memory, false, now).every((row) => !row.quiet));
  const check = memory.timeline.at(-1);
  check.progressAt = now - 1000;
  assert.equal(timelineRows(memory, true, now).at(-1).quiet, false);

  check.endedAt = now;
  memory.timeline.push({ stage: 'completed', startedAt: now, progressAt: now, endedAt: now });
  assert.equal(timelineRows(memory, false, now + 600_000).at(-2).elapsed, 600_000);
  assert.equal(timelineRows(memory, false, now + 600_000).at(-1).elapsed, 0);
});

test('timeline includes a legacy PR milestone even when its opening time is unknown', async () => {
  const { timelineRows } = await import('../ui/lib/ticket-timeline.ts');
  const now = Date.parse('2026-02-01T00:00:00Z');
  const ci = { stage: 'ci', startedAt: now - 3600_000, progressAt: now, endedAt: now };
  const memory = { pr: 12, mergedAt: now, timeline: [ci] };
  const rows = timelineRows(memory, false, now);
  assert.deepEqual(rows.map(({ stage }) => stage), ['pr', 'ci', 'completed']);
  assert.equal(rows[0].detail, 'PR #12 opened');
  assert.equal(rows[0].startedAt, null);
  assert.equal(rows[0].elapsed, null);

  const pr = { stage: 'pr', startedAt: now - 7200_000, progressAt: now - 7200_000, endedAt: now - 7200_000 };
  assert.deepEqual(timelineRows({ ...memory, timeline: [pr, ci] }, false, now).map(({ stage }) => stage), ['pr', 'ci', 'completed']);
});
