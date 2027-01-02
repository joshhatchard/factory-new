// End-to-end replays of unattended tickets: a real Fixer and real Git against a
// local bare remote, with a simulated provider, GitHub and macOS notifications.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { runFile, run } = require('../src/main/shell');
const { Fixer } = require('../src/main/fixer');
const { ActionNotifications } = require('../src/main/actionNotifications');
const { UsageLedger } = require('../src/main/efficiency');
const labels = require('../src/main/labels');
const { tmpdir, makeRepos, sh } = require('./helpers');

const MINUTE = 60_000;
const KEY = 'josh/app#7';
const clean = { ok: true, text: 'REVIEW: clean' };
const review = (...findings) => ({ ok: true, text: `REVIEW: findings\n${JSON.stringify(findings)}` });
const blocker = { severity: 'blocker', text: 'Saving an empty list deletes the saved colours.', identity: { path: 'blue.txt', anchor: 'save', invariant: 'keep-colours' } };
const minors = [
  { severity: 'minor', text: 'Cover the empty list in a test.', followUp: true },
  { severity: 'minor', text: 'Tidy the button spacing.', followUp: false },
];

// Writes a change, and on a review repair a named regression for the blocker.
function implement(o) {
  const repair = /BEGIN UNTRUSTED REVIEW FINDINGS/.test(o.prompt);
  fs.writeFileSync(path.join(o.cwd, repair ? 'fixed.txt' : 'blue.txt'), 'blue');
  fs.mkdirSync(path.join(o.cwd, 'test'), { recursive: true });
  fs.writeFileSync(path.join(o.cwd, 'package.json'), '{"scripts":{"test":"node --test test/*.test.js"}}');
  fs.writeFileSync(path.join(o.cwd, repair ? 'test/repair.test.js' : 'test/base.test.js'),
    `require('node:test')('${repair ? 'Factory regression 1: colours stay' : 'base'}', () => {});\n`);
  return { ok: true, text: 'done', usage: { sessionId: 'worker', outputTokens: 10 }, durationMs: 60_000 };
}

function replay(t, { engine, settings = {}, checks = 'success' } = {}) {
  const repos = makeRepos();
  const dataDir = tmpdir();
  const issues = { 7: { number: 7, title: 'Make it blue', body: 'Change the colour', state: 'open', labels: [{ name: 'factory' }, { name: labels.STATES.approved }] } };
  const pulls = {};
  const calls = [];
  const gh = {
    listIssues: async (_r, label) => Object.values(issues).filter((i) => labels.names(i.labels).includes(label)),
    getIssue: async (_r, n) => issues[n],
    setIssueLabels: async (_r, n, names) => { issues[n].labels = names.map((name) => ({ name })); },
    comment: async (_r, n, body) => calls.push(['comment', n, body]),
    api: async () => [],
    createPull: async (_r, fields) => {
      calls.push(['pr', fields]);
      const number = 101 + Object.keys(pulls).length;
      return pulls[number] = { number, html_url: `https://github.com/josh/app/pull/${number}`, ...fields };
    },
    getPull: async (_r, n) => {
      const pr = pulls[n];
      if (!pr) return null;
      const ref = (name) => ({ ref: name, sha: sh(repos.root, '--git-dir', repos.remote, 'rev-parse', name) });
      return { ...pr, state: 'open', mergeable: true, head: ref(pr.head), base: ref(pr.base) };
    },
    checksState: async () => sim.checks,
    mergePull: async (_r, n, sha) => { calls.push(['merge', n, sha]); return { merged: true, sha: `merge-${sha}` }; },
    ensureLabels: async () => {},
    createIssue: async (_r, fields) => {
      calls.push(['issue', fields]);
      return issues[200] = { ...fields, number: 200, state: 'open', labels: fields.labels.map((name) => ({ name })) };
    },
  };
  const cfg = {
    apps: [{ id: 'a', name: 'App', path: repos.local, repo: 'josh/app', branch: 'main', engine: null, checkCommand: '' }],
    settings: { defaultEngine: 'claude', customEngines: [], autoMerge: true, requireDiffReview: true, fixerPaused: false, ...settings },
  };
  const notices = [];
  class Notification extends EventEmitter {
    static isSupported() { return true; }
    constructor(options) { super(); this.options = options; }
    show() { notices.push(this.options.body); }
  }
  const sim = { repos, dataDir, issues, pulls, calls, gh, cfg, notices, checks, runs: [] };
  const build = () => {
    sim.fixer = new Fixer({
      getConfig: () => cfg, gh, dataDir,
      tickets: { localScreenshot: () => null, refresh: () => {} },
      ghCli: async (args) => runFile('git', ['clone', '-q', repos.remote, args[3]]),
      exec: (args, opts) => runFile('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], opts),
      shell: async (cmd, opts) => (cmd.startsWith('npm install') ? { code: 0, stdout: '', stderr: '' }
        : run(cmd === 'npm test' ? 'env -u NODE_TEST_CONTEXT npm test' : cmd, opts)),
      runEngineFn: async (o) => { sim.runs.push(o); return (engine || implement)(o, sim); },
      installed: async () => ({ claude: true, codex: true }),
    });
    sim.alerts = new ActionNotifications({ dataDir, platform: 'darwin', Notification, app: { dock: { bounce: () => {} } }, navigate: () => {} });
  };
  build();
  t.after(() => {
    fs.rmSync(repos.root, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  sim.restart = build;
  sim.mem = () => sim.fixer.memory[KEY];
  // One scheduler pass, the ticket refresh it triggers, and the alert poll.
  sim.observe = () => sim.fixer.observeTickets('josh/app', Object.values(issues)
    .map((i) => ({ number: i.number, state: labels.stateOf(i.labels), closed: i.state === 'closed' })));
  sim.tick = async () => {
    await sim.fixer.tick();
    await sim.fixer.drain();
    sim.observe();
    sim.alerts.poll(cfg.apps, sim.fixer.memory, sim.fixer.factoryAlert);
  };
  sim.stalls = (at) => {
    sim.fixer.checkStalls(at);
    sim.alerts.poll(cfg.apps, sim.fixer.memory, sim.fixer.factoryAlert);
  };
  sim.of = (type) => calls.filter(([name]) => name === type);
  return sim;
}

const reviewer = (...verdicts) => (o) => (o.mode === 'draft' ? verdicts.shift() || clean : implement(o));

test('replay: a blocker is repaired in the same session and the checked head merges unattended', async (t) => {
  const s = replay(t, { engine: reviewer(review(blocker), clean) });
  await s.tick();
  await s.tick();
  await s.tick();
  const repair = s.runs.find((o) => /BEGIN UNTRUSTED REVIEW FINDINGS/.test(o.prompt));
  assert.equal(repair.sessionId, 'worker');
  assert.match(s.runs.at(-1).prompt, /re-review of a targeted repair/);
  assert.equal(s.of('merge').length, 1);
  assert.equal(s.of('issue').length, 0);
  assert.deepEqual(s.notices, []);
});

test('replay: minor findings merge without a click and become one follow-up issue', async (t) => {
  const s = replay(t, { engine: reviewer(review(...minors)) });
  await s.tick();
  await s.tick();
  assert.deepEqual(s.of('merge').map((call) => call[1]), [101]);
  assert.equal(s.runs.filter((o) => o.mode === 'fix' && o.issue === 7).length, 1);
  assert.equal(s.of('issue').length, 1);
  assert.match(s.of('issue')[0][1].body, /empty list[\s\S]+button spacing/);
  assert.deepEqual(s.notices, []);
});

test('replay: a run that changes nothing is retried differently, switches engine once, then alerts', async (t) => {
  const s = replay(t, { engine: () => ({ ok: true, text: 'Nothing to change.', usage: { outputTokens: 5 }, durationMs: 60_000 }) });
  await s.tick();
  await s.tick();
  await s.tick();
  assert.deepEqual(s.runs.map((o) => o.engineId), ['claude', 'claude', 'codex']);
  assert.doesNotMatch(s.runs[0].prompt, /previous attempt/);
  for (const o of s.runs.slice(1)) {
    assert.match(o.prompt, /previous attempt[\s\S]+Nothing to change/);
    assert.ok(!o.sessionId);
  }
  assert.equal(labels.stateOf(s.issues[7].labels), 'needsHelp');
  await s.tick();
  s.restart();
  await s.tick();
  assert.equal(s.runs.length, 3);
  assert.equal(s.notices.length, 1);
  assert.match(s.notices[0], /josh\/app #7/);
});

test('replay: a capacity limit is a silent wait that resumes by itself and costs no attempt', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2027-01-02T01:00:00Z') });
  let limited = true;
  const s = replay(t, { engine: (o) => {
    if (o.mode === 'draft') return clean;
    if (!limited) return implement(o);
    return { ok: false, stderr: "You've hit your usage limit", usage: { outputTokens: 40 }, durationMs: 60_000 };
  } });
  await s.tick();
  assert.match(s.mem().blockedReason, /rate limited; retrying automatically/i);
  assert.ok(s.mem().cooldownUntil > Date.now(), 'the status carries its resume time');
  assert.equal(s.fixer.ledger.ticket('josh/app', 7).paidAttempts, 0);
  s.stalls(Date.now());
  s.stalls(Date.now() + 4 * MINUTE);
  assert.deepEqual(s.notices, []);
  limited = false;
  t.mock.timers.setTime(Date.now() + 6 * MINUTE);
  await s.tick();
  assert.equal(s.of('pr').length, 1);
  assert.deepEqual(s.notices, []);
});

test('replay: 30 minutes in one stage alerts once, across polls and restarts', async (t) => {
  const s = replay(t, { engine: reviewer(clean), checks: 'pending' });
  await s.tick();
  await s.tick();
  const start = Date.now();
  s.stalls(start);
  s.stalls(start + 29 * MINUTE);
  assert.deepEqual(s.notices, []);
  s.stalls(start + 31 * MINUTE);
  await s.tick();
  s.stalls(start + 45 * MINUTE);
  s.restart();
  s.observe();
  s.stalls(start + 90 * MINUTE);
  assert.equal(s.notices.length, 1);
  assert.match(s.notices[0], /josh\/app #7, PR #101\nCheck ci: no progress for 30 minutes/);
  assert.match(s.mem().stallAlert.reason, /No progress in ci for 30 minutes/);
  s.checks = 'success';
  await s.tick();
  assert.equal(s.of('merge').length, 1);
});

test('progress, a pause and a capacity wait reset the stall clock', async (t) => {
  const s = replay(t, { engine: reviewer(clean), checks: 'pending' });
  await s.tick();
  await s.tick();
  const start = Date.now();
  s.stalls(start);
  s.cfg.settings.fixerPaused = true;
  s.stalls(start + 20 * MINUTE);
  s.cfg.settings.fixerPaused = false;
  s.stalls(start + 31 * MINUTE);
  s.fixer.remember('josh/app', 7, { blockedReason: "Codex capacity reached Factory's 15% reserve" });
  s.stalls(start + 70 * MINUTE);
  s.fixer.remember('josh/app', 7, { blockedReason: null });
  s.stalls(start + 80 * MINUTE);
  s.fixer.recordStage(KEY, 'ci', 'GitHub checks passed', { head: 'next', ended: true });
  s.stalls(start + 115 * MINUTE);
  assert.deepEqual(s.notices, []);
  s.issues[7].state = 'closed';
  s.observe();
  s.stalls(start + 200 * MINUTE);
  assert.deepEqual(s.notices, []);
});

test('an engine that stops before doing any work spends no attempt, and repeats alert as Factory unable to run', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2027-01-02T01:00:00Z') });
  const s = replay(t, { engine: () => ({ ok: false, stderr: 'spawn failed', durationMs: 900 }) });
  for (let i = 0; i < 3; i++) {
    await s.tick();
    assert.equal(labels.stateOf(s.issues[7].labels), 'approved');
    t.mock.timers.setTime(Date.now() + 6 * MINUTE);
  }
  assert.equal(s.runs.length, 3);
  assert.equal(s.fixer.ledger.ticket('josh/app', 7).paidAttempts, 0);
  assert.equal(s.mem().actionRequired.kind, 'factory-blocked');
  assert.equal(s.notices.length, 1);
  assert.match(s.notices[0], /Claude Code runs and is signed in/);
});

test('an unstarted CI repair gives back its one attempt', async (t) => {
  let broken = false;
  const s = replay(t, { engine: (o) => (o.mode === 'draft' ? clean
    : broken ? { ok: false, stderr: 'spawn failed', durationMs: 10 } : implement(o)) });
  await s.tick();
  broken = true;
  s.checks = 'failure';
  s.gh.failedChecks = async () => [{ name: 'test', log: 'expected blue' }];
  await s.tick();
  assert.equal(s.mem().ciRetries, 0);
  assert.equal(labels.stateOf(s.issues[7].labels), 'prOpen');
  assert.equal(s.fixer.ledger.ticket('josh/app', 7).paidAttempts, 2, 'implementation and review only');
});

test('GitHub checks that stay broken get one repair, one on the other engine, then one alert', async (t) => {
  let n = 0;
  const s = replay(t, { settings: { requireDiffReview: false }, engine: (o) => {
    fs.writeFileSync(path.join(o.cwd, `change-${n++}.txt`), 'x');
    return { ok: true, text: 'done', usage: { outputTokens: 5 }, durationMs: 60_000 };
  } });
  s.gh.failedChecks = async () => [{ name: 'e2e', log: 'still red' }];
  await s.tick();
  s.checks = 'failure';
  for (let i = 0; i < 4; i++) await s.tick();
  assert.deepEqual(s.runs.map((o) => o.engineId), ['claude', 'claude', 'codex']);
  assert.match(s.runs[2].prompt, /still red/);
  assert.equal(s.mem().actionRequired.kind, 'repair-exhausted');
  assert.equal(s.notices.length, 1);
});

test('a review blocker that survives two repairs moves to the other engine once, then alerts', async (t) => {
  let round = 0;
  const s = replay(t, { settings: { ticketAttemptLimit: 10 }, engine: (o) => {
    if (o.mode === 'draft') return review(blocker);
    const result = implement(o);
    if (o.reviewRepair) fs.writeFileSync(path.join(o.cwd, 'fixed.txt'), `attempt ${++round}`);
    return result;
  } });
  for (let i = 0; i < 6; i++) await s.tick();
  const repairs = s.runs.filter((o) => o.reviewRepair);
  assert.deepEqual(repairs.map((o) => o.engineId), ['claude', 'claude', 'codex'], s.mem().blockedReason);
  assert.equal(s.runs.at(-1).engineId, 'codex', 'the reviewer follows the writer');
  assert.equal(s.mem().actionRequired.kind, 'repair-exhausted');
  assert.equal(s.of('merge').length, 0);
  assert.equal(s.notices.length, 1);
});

test('with the default allowance one repair fits, then the other engine gets one before the alert', async (t) => {
  let round = 0;
  const s = replay(t, { engine: (o) => {
    if (o.mode === 'draft') return review(blocker);
    const result = implement(o);
    if (o.reviewRepair) fs.writeFileSync(path.join(o.cwd, 'fixed.txt'), `attempt ${++round}`);
    return result;
  } });
  for (let i = 0; i < 6; i++) await s.tick();
  assert.deepEqual(s.runs.filter((o) => o.reviewRepair).map((o) => o.engineId), ['claude', 'codex'], s.mem().blockedReason);
  assert.equal(s.mem().actionRequired.kind, 'repair-exhausted');
  assert.equal(s.notices.length, 1);
});

test('a saved patch that keeps failing its checks moves to the other engine once, then alerts', async (t) => {
  let n = 0;
  const s = replay(t, { engine: (o) => {
    fs.writeFileSync(path.join(o.cwd, 'app.js'), `broken ${n++}`);
    return { ok: true, text: 'done', usage: { outputTokens: 5 }, durationMs: 60_000 };
  } });
  s.cfg.apps[0].checkCommand = 'test ! -e app.js || ! grep -q broken app.js';
  s.issues[7].body = 'Change `app.js`';
  for (let i = 0; i < 6; i++) await s.tick();
  assert.deepEqual(s.runs.map((o) => o.engineId), ['claude', 'claude', 'claude', 'claude', 'codex']);
  assert.equal(labels.stateOf(s.issues[7].labels), 'needsHelp');
  assert.equal(s.mem().actionRequired.kind, 'repair-exhausted');
  assert.equal(s.notices.length, 1);
});

test('an engine chosen on the ticket is never switched', async (t) => {
  const s = replay(t, { engine: () => ({ ok: true, text: 'Nothing.', durationMs: 60_000 }) });
  s.issues[7].labels.push({ name: 'engine:claude' });
  await s.tick();
  await s.tick();
  await s.tick();
  assert.deepEqual(s.runs.map((o) => o.engineId), ['claude', 'claude']);
  assert.equal(s.mem().actionRequired.kind, 'repair-exhausted');
});

test('an unreachable GitHub alerts once after 30 minutes and clears when it returns', async (t) => {
  const s = replay(t);
  const list = s.gh.listIssues;
  s.gh.listIssues = async () => { throw new Error('gh: not logged in'); };
  await s.tick();
  const start = Date.now();
  s.stalls(start + 29 * MINUTE);
  assert.deepEqual(s.notices, []);
  s.stalls(start + 31 * MINUTE);
  s.restart();
  await s.tick();
  s.stalls(start + 40 * MINUTE);
  assert.equal(s.notices.length, 1);
  assert.match(s.notices[0], /^Factory\nFactory cannot run: GitHub is unreachable/);
  s.gh.listIssues = list;
  s.issues[7].labels = [{ name: 'factory' }];
  await s.tick();
  assert.equal(s.fixer.factoryAlert, null);
});

test('failed intake calls that did no work are not attempts', () => {
  const ledger = new UsageLedger(tmpdir());
  const record = (extra) => ledger.record({ repo: 'a/b', issue: 1, stage: 'intake', engine: 'codex', outcome: 'failed', ...extra });
  record({ durationMs: 3000 });
  record({ durationMs: 60_000, usage: { inputTokens: 0, outputTokens: 0 } });
  record({ durationMs: 60_000, reason: 'rate-limited', usage: { inputTokens: 900, outputTokens: 20 } });
  assert.equal(ledger.ticket('a/b', 1).paidAttempts, 0);
  record({ durationMs: 60_000 });
  assert.equal(ledger.ticket('a/b', 1).paidAttempts, 1);
});

test('a stalled ticket explains itself in the ticket and Health views', async () => {
  const { diagnoseFactory } = await import('../ui/lib/factory-health.ts');
  const { ticketView } = await import('../ui/lib/ticket-view.ts');
  const memory = { pr: 3, stallAlert: { reason: 'No progress in ci for 30 minutes. GitHub checks are queued.' } };
  const ticket = { number: 7, title: 'Blue', state: 'prOpen', closed: false, labels: [] };
  const view = ticketView(ticket, { memory, repo: 'josh/app', jobs: [], settings: {} });
  assert.equal(view.status, 'Stalled');
  assert.match(view.detail + view.headline, /No progress in ci/);
  const health = diagnoseFactory({
    apps: [{ id: 'a', name: 'App', repo: 'josh/app' }], settings: {},
    tickets: { a: { items: [ticket] } }, fixer: { jobs: [], memory: { [KEY]: memory } },
  }, Date.now());
  const down = diagnoseFactory({ apps: [], settings: {}, tickets: {},
    fixer: { jobs: [], memory: {}, factoryAlert: { request: 'Factory cannot run: GitHub is unreachable' } } }, Date.now());
  assert.match(down.items.find((entry) => entry.id === 'factory').reason, /cannot run/);
  const item = health.items.find((entry) => entry.id === 'a#7');
  assert.equal(item.group, 'needs');
  assert.match(item.reason, /No progress in ci/);
});

test('workspaces of tickets finished over a day ago and unclaimed orphans are pruned, claimed or unsaved work is kept', async (t) => {
  const s = replay(t);
  const now = Date.now();
  const old = now - 25 * 60 * MINUTE;
  const root = path.join(s.dataDir, 'workspaces');
  const clone = (name) => {
    const dir = path.join(root, name);
    sh(s.repos.root, 'clone', '-q', s.repos.remote, dir);
    return dir;
  };
  const ticket = (number, patch) => {
    s.fixer.remember('josh/app', number, patch);
    return clone(`josh__app__factory_issue-${number}`);
  };
  const merged = ticket(1, { outcomeRecorded: true, mergedAt: old });
  const recent = ticket(2, { outcomeRecorded: true, mergedAt: now - MINUTE });
  const closed = ticket(3, { closedAt: old });
  const claimed = ticket(4, { closedAt: old, claimed: true });
  const dirty = ticket(5, { closedAt: old });
  fs.writeFileSync(path.join(dirty, 'app.js'), 'uncommitted');
  const unpublished = ticket(6, { closedAt: old, checkpointHead: 'x' });
  fs.writeFileSync(path.join(unpublished, 'saved.txt'), 'x');
  sh(unpublished, 'add', '-A');
  sh(unpublished, 'commit', '-qm', 'saved checkpoint');
  const open = ticket(8, { pr: 4 });
  // A ticket closed before closure times were recorded.
  const legacy = ticket(9, { pr: 5 });
  s.issues[9] = { number: 9, state: 'closed', closed_at: new Date(old).toISOString(), labels: [] };
  s.issues[8] = { number: 8, state: 'open', labels: [] };
  const orphan = clone('josh__app__0');
  fs.mkdirSync(path.join(root, 'half-cloned'));
  const dirtyOrphan = clone('josh__gone__factory_issue-1');
  fs.writeFileSync(path.join(dirtyOrphan, 'notes.txt'), 'x');

  const pruned = await s.fixer.pruneWorkspaces(now);
  assert.deepEqual(pruned.sort(), ['half-cloned', 'josh__app__0', 'josh__app__factory_issue-1', 'josh__app__factory_issue-3', 'josh__app__factory_issue-9']);
  for (const dir of [merged, closed, legacy, orphan]) assert.ok(!fs.existsSync(dir), dir);
  for (const dir of [recent, claimed, dirty, unpublished, open, dirtyOrphan]) assert.ok(fs.existsSync(dir), dir);
  assert.ok(s.fixer.log.some(({ line }) => /Pruned workspace josh__app__factory_issue-1: ticket josh\/app#1 was merged/.test(line)));
});
