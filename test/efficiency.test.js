const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { tmpdir } = require('./helpers');
const { UsageLedger, parseUsage, scopesOverlap, pathsFromIssue, Scheduler, ProjectBrain, reviewGate, spendGate, routeTask, validatePlan, plannerPrompt } = require('../src/main/efficiency');
const { runEngine } = require('../src/main/engineRunner');
// Never read this Mac's real Codex model list.
process.env.CODEX_HOME = require('node:path').join(__dirname, 'no-codex-home');

test('stage 1: ledger records actual JSON usage and failures without prompt text', () => {
  const dir = tmpdir();
  const ledger = new UsageLedger(dir);
  const usage = parseUsage('{"session_id":"s1","model":"sonnet","usage":{"input_tokens":12,"output_tokens":7,"cache_read_input_tokens":4}}\n');
  ledger.record({ repo: 'me/app', issue: 8, stage: 'fix', attempt: 1, engine: 'claude', usage, outcome: 'failed', durationMs: 25, prompt: 'secret' });
  const state = ledger.ticket('me/app', 8);
  assert.equal(state.totals.inputTokens, 12);
  assert.equal(state.totals.outputTokens, 7);
  assert.equal(state.totals.cacheReadTokens, 4);
  assert.equal(state.runs[0].sessionId, 's1');
  assert.equal(JSON.stringify(state).includes('secret'), false);
  assert.equal(state.retries, 0, 'a failed initial worker is not itself a retry');
});

test('spend gate totals every paid stage but numbers retries within their stage', () => {
  const dir = tmpdir(); const ledger = new UsageLedger(dir);
  ledger.record({ repo: 'me/app', issue: 8, stage: 'intake', attempt: 1, engine: 'claude', usage: { outputTokens: 4 } });
  ledger.record({ repo: 'me/app', issue: 8, stage: 'fix', attempt: 1, engine: 'claude', usage: { outputTokens: 5 } });
  ledger.record({ repo: 'me/app', issue: 8, stage: 'retry', attempt: 1, engine: 'claude', usage: { outputTokens: 6 } });
  const history = ledger.ticket('me/app', 8);
  assert.equal(history.stageAttempts.intake, 1);
  assert.equal(history.stageAttempts.fix, 1);
  assert.equal(history.stageAttempts.retry, 1);
  assert.equal(spendGate(history, { ticketAttemptLimit: 3, ticketOutputBudget: 20 }).ok, false);
  assert.match(spendGate(history, { ticketAttemptLimit: 5, ticketOutputBudget: 15 }).reason, /budget/i);
});

test('retry accounting counts repair semantics, not successful planned workers or outcomes', () => {
  const ledger = new UsageLedger(tmpdir());
  // Two distinct planned workers are useful implementation work, not retries.
  ledger.record({ repo: 'me/app', issue: 8, stage: 'fix', attempt: 1, workerId: 'api', engine: 'claude', usage: {} });
  ledger.record({ repo: 'me/app', issue: 8, stage: 'fix', attempt: 1, workerId: 'ui', engine: 'claude', usage: {} });
  ledger.recordOutcome({ repo: 'me/app', issue: 8, taskClass: 'medium', outcome: 'merged', retries: 0, engine: 'claude' });
  assert.equal(ledger.ticket('me/app', 8).retries, 0);
  assert.equal(spendGate(ledger.ticket('me/app', 8), { ticketAttemptLimit: 3 }).ok, true, 'outcomes are not paid attempts');

  ledger.record({ repo: 'me/app', issue: 9, stage: 'fix', attempt: 1, engine: 'claude', usage: {}, outcome: 'failed' });
  ledger.record({ repo: 'me/app', issue: 9, stage: 'retry', attempt: 1, repairOf: 'fix:1', engine: 'claude', usage: {}, outcome: 'success' });
  assert.equal(ledger.ticket('me/app', 9).retries, 1);
});

test('ledger preserves zero-usage failures without charging them, but charges later successful work', () => {
  const ledger = new UsageLedger(tmpdir());
  const zero = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
  ledger.record({ repo: 'me/app', issue: 9, stage: 'intake', engine: 'claude', usage: zero, outcome: 'failed', reason: 'intake-failed' });
  ledger.record({ repo: 'me/app', issue: 9, stage: 'fix', engine: 'claude', usage: zero, outcome: 'failed' });
  ledger.record({ repo: 'me/app', issue: 9, stage: 'fix', engine: 'codex', usage: zero, outcome: 'success' });
  ledger.record({ repo: 'me/app', issue: 9, stage: 'retry', repairOf: 'fix:1', engine: 'codex', usage: zero, outcome: 'success' });
  const history = ledger.ticket('me/app', 9);
  assert.equal(history.runs.length, 4, 'raw operational history remains intact');
  assert.deepEqual(history.stageAttempts, { fix: 1, retry: 1 });
  assert.equal(history.paidAttempts, 2);
  assert.equal(history.retries, 1);
  assert.equal(spendGate(history, { ticketAttemptLimit: 5 }).ok, true);
});

test('unknown or usage-bearing failures remain paid while explicit quota denial without usage does not', () => {
  const ledger = new UsageLedger(tmpdir());
  ledger.record({ repo: 'me/app', issue: 10, stage: 'fix', engine: 'claude', usage: {}, outcome: 'failed' });
  ledger.record({ repo: 'me/app', issue: 10, stage: 'retry', repairOf: 'fix:1', engine: 'claude', usage: { outputTokens: 2 }, outcome: 'failed' });
  ledger.record({ repo: 'me/app', issue: 10, stage: 'retry', repairOf: 'fix:2', engine: 'claude', usage: {}, outcome: 'failed', reason: 'rate-limited' });
  const history = ledger.ticket('me/app', 10);
  assert.equal(history.paidAttempts, 2);
  assert.equal(history.retries, 1);
});

test('a failed call with cache writes is paid work even when input, output, and cache reads are zero', () => {
  const ledger = new UsageLedger(tmpdir());
  ledger.record({ repo: 'me/app', issue: 11, stage: 'fix', engine: 'claude', outcome: 'failed', usage: {
    inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 1,
  } });
  const history = ledger.ticket('me/app', 11);
  assert.equal(history.paidAttempts, 1);
  assert.deepEqual(history.stageAttempts, { fix: 1 });
});

test('stage 2: scheduler blocks overlapping unknown work but permits independent paths', () => {
  assert.equal(scopesOverlap(['src/a.js'], ['src/b.js']), false);
  assert.equal(scopesOverlap([], ['src/b.js']), true);
  assert.equal(scopesOverlap(['LICENSE'], ['license']), true);
  assert.equal(scopesOverlap(['LICENSE'], ['docs/LICENSE']), false);
  assert.equal(scopesOverlap(['docs'], ['docs/LICENSE']), true);
  const scheduler = new Scheduler();
  assert.equal(scheduler.canRun({ repo: 'me/app', number: 2, paths: ['src/b.js'] }, [{ repo: 'me/app', number: 1, paths: ['src/a.js'] }]), true);
  assert.equal(scheduler.canRun({ repo: 'me/app', number: 2, paths: [] }, [{ repo: 'me/app', number: 1, paths: ['src/a.js'] }]), false);
});

test('issue scope accepts explicit paths but treats screenshot links and prose as unknown', () => {
  assert.deepEqual(pathsFromIssue({ body: 'Edit `README.md`, `LICENSE`, `Dockerfile`, `./gradlew` and `./.gitignore`' }), ['README.md', 'LICENSE', 'Dockerfile', 'gradlew', '.gitignore']);
  assert.deepEqual(pathsFromIssue({ body: 'Edit `README.md` and `src/../LICENSE`' }), []);
  assert.deepEqual(pathsFromIssue({ body: Array.from({ length: 33 }, (_, i) => '`file-' + i + '.md`').join(' ') }), []);
  assert.deepEqual(pathsFromIssue({ title: 'Update `src/a.js`', body: 'See https://example.test/screenshots/a.png' }), ['src/a.js']);
  assert.deepEqual(pathsFromIssue({ title: 'Screenshot', body: '![Screenshot](https://example.test/screenshots/a.png)\nApp: Demo\nPlease improve the page.' }), []);
});

test('stage 5: project brain updates changed files only and is revision cached', () => {
  const dir = tmpdir(); const repo = path.join(dir, 'repo'); fs.mkdirSync(repo); fs.writeFileSync(path.join(repo, 'a.js'), 'const x = 1;\n');
  const brain = new ProjectBrain(dir);
  const first = brain.update({ repo: 'me/app', cwd: repo, revision: 'a', changedFiles: ['a.js'] });
  assert.match(first.context, /a\.js/);
  const second = brain.update({ repo: 'me/app', cwd: repo, revision: 'a', changedFiles: [] });
  assert.equal(second.changed, false);
});

test('project brain selects issue paths and persists conventions and lessons only when supplied by a verified merge', () => {
  const dir = tmpdir(); const repo = path.join(dir, 'repo'); fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'src', 'a.js'), 'const a = 1;\n'); fs.writeFileSync(path.join(repo, 'src', 'b.js'), 'const b = 2;\n');
  const brain = new ProjectBrain(dir);
  brain.update({ repo: 'me/app', cwd: repo, revision: 'a', changedFiles: ['src/a.js', 'src/b.js'], conventions: ['Use node:test'] });
  brain.learn('me/app', 'Keep focused tests', { verified: false });
  brain.learn('me/app', 'Keep focused tests', { verified: true });
  const context = brain.context('me/app', ['src/a.js']);
  assert.match(context, /src\/a\.js/);
  assert.doesNotMatch(context, /src\/b\.js/);
  assert.match(context, /convention: Use node:test/);
  assert.match(context, /lesson: Keep focused tests/);
});

test('verified tree maps prune deletions and exclude sensitive, symlink and binary entries without retaining snippets', () => {
  const brain = new ProjectBrain(tmpdir());
  brain.updateVerified({ repo: 'me/app', revision: 'sha-1', files: [
    { path: 'src/a.js', type: 'blob', bytes: 21 },
    { path: '.env', type: 'blob', bytes: 12 },
    { path: 'assets/logo.png', type: 'blob', bytes: 12, binary: true },
    { path: 'src/link.js', type: 'blob', symlink: true },
  ], lessons: ['Verified repair pattern: rerun the focused test after a check failure.'] });
  const first = brain.context('me/app');
  assert.match(first, /src\/a\.js: js source/);
  assert.doesNotMatch(first, /\.env|logo|link/);
  brain.updateVerified({ repo: 'me/app', revision: 'sha-2', files: [{ path: 'src/b.js', type: 'blob', bytes: 10 }] });
  const second = brain.context('me/app');
  assert.doesNotMatch(second, /src\/a\.js/);
  assert.match(second, /src\/b\.js/);
});

test('planner validation enforces bounded owned paths, acceptance and ordered dependencies', () => {
  const valid = validatePlan({ tasks: [
    { id: 'one', title: 'Add API', paths: ['src/api.js'], acceptance: ['returns a value'], dependsOn: [] },
    { id: 'two', title: 'Use API', paths: ['src/ui.js'], acceptance: ['renders result'], dependsOn: ['one'] },
  ] });
  assert.equal(valid.ok, true);
  assert.deepEqual(valid.plan.tasks.map((t) => t.id), ['one', 'two']);
  assert.equal(validatePlan({ tasks: [{ id: 'one', paths: [], acceptance: [] }] }).ok, false);
  assert.match(plannerPrompt({ issue: { number: 1, title: 'Big', body: '' }, base: 'main' }), /read-only/i);
});

test('adaptive routing changes effort only after conservative completed cohorts and never replaces an explicit engine', () => {
  const dir = tmpdir(); const ledger = new UsageLedger(dir);
  for (let i = 0; i < 6; i++) ledger.recordOutcome({ repo: 'me/app', issue: i, taskClass: 'medium', outcome: 'merged', retries: 0, engine: 'claude' });
  const adaptive = routeTask({ issue: { title: 'Normal change', size: 'medium' }, engineId: 'auto', settings: { defaultEngine: 'claude', normalModel: 'sonnet' }, history: ledger });
  assert.equal(adaptive.effort, 'low');
  const explicit = routeTask({ issue: { title: 'Normal change', size: 'medium' }, engineId: 'codex', settings: { defaultEngine: 'claude' }, history: ledger });
  assert.equal(explicit.engineId, 'codex');
  assert.equal(explicit.effort, 'explicit');
  const codex = routeTask({ issue: { title: 'Normal change', size: 'medium' }, engineId: 'auto', settings: { defaultEngine: 'codex' }, history: ledger });
  assert.equal(codex.effort, 'normal', 'Claude evidence never trains a Codex route');
});

test('adaptive learning is scoped by repo, engine and class and high effort changes routing', () => {
  const ledger = new UsageLedger(tmpdir());
  for (let i = 0; i < 8; i++) ledger.recordOutcome({ repo: 'me/app', issue: i, taskClass: 'medium', outcome: 'merged', retries: 1, engine: 'claude' });
  // Another engine/repository cannot train this route.
  for (let i = 0; i < 20; i++) ledger.recordOutcome({ repo: 'other/app', issue: i, taskClass: 'medium', outcome: 'merged', retries: 0, engine: 'codex' });
  const routed = routeTask({ repo: 'me/app', issue: { title: 'Normal change', size: 'medium' }, engineId: 'auto', settings: { defaultEngine: 'claude', normalModel: 'sonnet', complexModel: 'opus' }, history: ledger });
  assert.equal(routed.effort, 'high');
  assert.equal(routed.model, 'opus');
  const explicit = routeTask({ repo: 'me/app', issue: { title: 'Normal change', size: 'medium' }, engineId: 'claude', settings: { defaultEngine: 'claude', normalModel: 'sonnet' }, history: ledger });
  assert.equal(explicit.effort, 'explicit');
});

test('stage 8: review gate requires a matching reviewed head and blocks high risk', () => {
  assert.equal(reviewGate({ changedFiles: ['README.md'], head: 'a', reviewedHead: null }).required, true);
  assert.equal(reviewGate({ changedFiles: ['src/a.js'], head: 'a', reviewedHead: 'b' }).ok, false);
  assert.equal(reviewGate({ changedFiles: ['src/auth.js'], head: 'a', reviewedHead: 'a', verdict: 'clean', approved: false }).reason, 'human approval required');
  assert.match(reviewGate({ changedFiles: ['README.md'], head: 'a', reviewedHead: 'a', verdict: 'clean', incomplete: true }).reason, /truncated or binary/);
});

test('stage 1 integration: engine runner returns observed JSONL usage on failure', async () => {
  const res = await runEngine({ engineId: 'codex', mode: 'draft', prompt: 'safe', cwd: process.cwd(), runner: async (_cmd, opts) => {
    opts.onLine('{"session_id":"c1","model":"gpt","usage":{"input_tokens":3,"output_tokens":2}}');
    return { code: 1, stdout: '', stderr: 'rate limited' };
  } });
  assert.equal(res.ok, false);
  assert.equal(res.usage.inputTokens, 3);
  assert.equal(res.usage.sessionId, 'c1');
  assert.ok(res.durationMs >= 0);
});

test('structured CLI events decode replies and Claude/Codex usage without inventing tokens', () => {
  const { parseEngineOutput } = require('../src/main/engineRunner');
  const claude = parseEngineOutput('claude', '{"result":"draft reply","modelUsage":{"sonnet":{"inputTokens":11,"outputTokens":4}}}');
  assert.equal(claude.text, 'draft reply');
  assert.equal(claude.usage.inputTokens, 11);
  const codex = parseEngineOutput('codex', [
    '{"type":"thread.started","thread_id":"t-1"}',
    '{"type":"turn.completed","usage":{"input_tokens":9,"output_tokens":3,"cached_input_tokens":2}}',
    '{"type":"item.completed","item":{"type":"agent_message","text":"fixed it"}}',
  ].join('\n'));
  assert.equal(codex.text, 'fixed it');
  assert.equal(codex.usage.sessionId, 't-1');
  assert.equal(codex.usage.cacheReadTokens, 2);
  assert.equal(codex.usage.cacheWriteTokens, null);
});

test('usage-limit messages from both CLIs give a reset time', () => {
  const { quotaResetAt } = require('../src/main/efficiency');
  const now = new Date(2026, 11, 27, 22, 0).getTime();
  const at = (...d) => new Date(...d).getTime() + 60_000;
  assert.equal(quotaResetAt('try again at Dec 28th, 2026 12:33 AM.', now), at(2026, 11, 28, 0, 33));
  assert.equal(quotaResetAt("You've hit your 5-hour limit · resets 10:20pm (Australia/Sydney)", now), at(2026, 11, 27, 22, 20));
  assert.equal(quotaResetAt('resets 3am', now), at(2026, 11, 28, 3, 0));
  assert.equal(quotaResetAt('resets Jan 1 at 5am', now), at(2027, 0, 1, 5, 0));
  for (const odd of ['rate limit', 'resets 9:55pm', 'try again at Mar 3rd, 2029 1:00 AM', null]) assert.equal(quotaResetAt(odd, now), now + 300_000);
});
