const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { runFile } = require('../src/main/shell');
const { Fixer, detectChecks, fixPrompt, parseFixSummary, checksFromWorkflows, needsPlaywright } = require('../src/main/fixer');
const labels = require('../src/main/labels');
const { tmpdir, makeRepos, sh } = require('./helpers');

function fakeGh(issues) {
  const calls = [];
  const pulls = {};
  let prN = 100;
  return {
    calls, pulls,
    listIssues: async (repo, label) => Object.values(issues).filter((i) => labels.names(i.labels).includes(label)),
    getIssue: async (repo, n) => issues[n],
    setIssueLabels: async (repo, n, l) => { issues[n].labels = l.map((name) => ({ name })); calls.push(['labels', n, l]); },
    comment: async (repo, n, body) => calls.push(['comment', n, body]),
    api: async () => [],
    createPull: async (repo, f) => { prN++; pulls[prN] = { number: prN, html_url: `https://github.com/${repo}/pull/${prN}`, ...f }; calls.push(['pr', f]); return pulls[prN]; },
    getPull: async (repo, n) => pulls[n],
    checksState: async () => pulls.checks || 'success',
    mergePull: async (repo, n) => { pulls[n].merged = true; calls.push(['merge', n]); },
  };
}

function setup({ engine, checkCommand = '', autoMerge = false } = {}) {
  const repos = makeRepos();
  const dataDir = tmpdir();
  const issues = { 7: { number: 7, title: 'Make it blue', body: 'Change the colour', labels: [{ name: 'factory' }, { name: 'factory:approved' }] } };
  const gh = fakeGh(issues);
  const cfg = {
    apps: [{ id: 'a', name: 'App', path: repos.local, repo: 'josh/app', branch: 'main', engine: null, checkCommand }],
    settings: { defaultEngine: 'claude', customEngines: [], autoMerge, fixerPaused: false },
  };
  const engineRuns = [];
  const fixer = new Fixer({
    getConfig: () => cfg,
    gh,
    dataDir,
    tickets: { localScreenshot: () => null, refresh: () => {} },
    // "gh repo clone" -> clone the local bare remote instead of GitHub
    ghCli: async (args) => runFile('git', ['clone', '-q', repos.remote, args[3]]),
    exec: (args, opts) => runFile('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], opts),
    shell: async (cmd, opts) => (cmd.startsWith('npm install') ? { code: 0, stdout: '', stderr: '' } : require('../src/main/shell').run(cmd, opts)),
    runEngineFn: async (o) => { engineRuns.push(o); return engine ? engine(o) : { ok: true, text: 'done' }; },
    installed: async () => ({ claude: true }),
  });
  return { repos, fixer, gh, issues, engineRuns, cfg };
}

test('detectChecks ignores the npm placeholder test script', () => {
  assert.deepEqual(detectChecks({ scripts: { test: 'echo "Error: no test specified" && exit 1', lint: 'eslint .' } }), ['npm run lint']);
  assert.deepEqual(detectChecks({ scripts: { test: 'vitest', typecheck: 'tsc' } }), ['npm test', 'npm run typecheck']);
  assert.deepEqual(detectChecks(null), []);
});

test('fixPrompt tells the engine not to commit and which checks must pass', () => {
  const p = fixPrompt({ issue: { number: 3, title: 'T', body: 'B' }, screenshot: '/s.png', checks: ['npm test'] });
  assert.match(p, /#3/);
  assert.match(p, /Do not commit/);
  assert.match(p, /npm test/);
  assert.match(p, /\/s\.png/);
});

test('fixes an approved ticket: branch, engine, checks, push, PR, labels', async () => {
  const { repos, fixer, gh, issues, engineRuns } = setup({
    checkCommand: 'test -f blue.txt',
    engine: (o) => { fs.writeFileSync(path.join(o.cwd, 'blue.txt'), 'blue'); return { ok: true, text: 'Done.\nPR_TITLE: Make the header blue\nSUMMARY:\n- Made it blue.\n- Kept contrast' }; },
  });
  await fixer.tick();
  assert.equal(engineRuns.length, 1);
  assert.equal(engineRuns[0].mode, 'fix');
  assert.equal(engineRuns[0].engineId, 'claude');
  const remoteFile = sh(repos.root, '--git-dir', repos.remote, 'show', 'factory/issue-7:blue.txt');
  assert.equal(remoteFile, 'blue');
  const pr = gh.calls.find((c) => c[0] === 'pr')[1];
  assert.equal(pr.head, 'factory/issue-7');
  assert.equal(pr.base, 'main');
  assert.equal(pr.title, 'Make the header blue');
  assert.match(pr.body, /^## Summary\n\n- Made it blue\.\n- Kept contrast/);
  assert.match(pr.body, /Fixes #7/);
  assert.equal(labels.stateOf(issues[7].labels), 'prOpen');
  assert.equal(fixer.memory['josh/app#7'].pr, 101);
  assert.equal(fixer.current, null);
});

test('a ticket label picks the engine', async () => {
  const { fixer, issues, engineRuns } = setup({
    engine: (o) => { fs.writeFileSync(path.join(o.cwd, 'x.txt'), '1'); return { ok: true, text: '' }; },
  });
  issues[7].labels.push({ name: 'engine:codex' });
  fixer.installed = async () => ({ codex: true });
  await fixer.tick();
  assert.equal(engineRuns[0].engineId, 'codex');
});

test('no changes -> needs help, no PR', async () => {
  const { fixer, gh, issues } = setup({ engine: () => ({ ok: true, text: 'Nothing to do' }) });
  await fixer.tick();
  assert.equal(labels.stateOf(issues[7].labels), 'needsHelp');
  assert.ok(!gh.calls.some((c) => c[0] === 'pr'));
  assert.match(gh.calls.filter((c) => c[0] === 'comment').pop()[2], /without changing any files/);
});

test('failing checks get one retry, then the branch is pushed without a PR', async () => {
  const { repos, fixer, gh, issues, engineRuns } = setup({
    checkCommand: 'exit 1',
    engine: (o) => { fs.writeFileSync(path.join(o.cwd, 'y.txt'), String(Math.random())); return { ok: true, text: '' }; },
  });
  await fixer.tick();
  assert.equal(engineRuns.length, 2);
  assert.match(engineRuns[1].prompt, /failed/);
  assert.equal(labels.stateOf(issues[7].labels), 'needsHelp');
  assert.ok(!gh.calls.some((c) => c[0] === 'pr'));
  assert.ok(sh(repos.root, '--git-dir', repos.remote, 'branch', '--list', 'factory/issue-7'));
});

test('a missing engine is reported on the ticket', async () => {
  const { fixer, issues, engineRuns } = setup();
  fixer.installed = async () => ({ claude: false });
  await fixer.tick();
  assert.equal(engineRuns.length, 0);
  assert.equal(labels.stateOf(issues[7].labels), 'needsHelp');
});

test('pause stops new work', async () => {
  const { fixer, cfg, engineRuns } = setup();
  cfg.settings.fixerPaused = true;
  await fixer.tick();
  assert.equal(engineRuns.length, 0);
});

test('auto-merge merges only when on and checks pass', async () => {
  const s = setup({ engine: (o) => { fs.writeFileSync(path.join(o.cwd, 'z.txt'), '1'); return { ok: true, text: '' }; } });
  await s.fixer.tick();
  const prNumber = s.fixer.memory['josh/app#7'].pr;
  s.gh.pulls[prNumber].state = 'open';
  s.gh.pulls[prNumber].mergeable = true;
  s.gh.pulls[prNumber].head = { sha: 'abc' };

  await s.fixer.mergeTick();
  assert.ok(!s.gh.calls.some((c) => c[0] === 'merge'), 'off by default');

  s.cfg.settings.autoMerge = true;
  s.gh.pulls.checks = 'pending';
  await s.fixer.mergeTick();
  assert.ok(!s.gh.calls.some((c) => c[0] === 'merge'), 'waits for pending checks');

  s.gh.pulls.checks = 'success';
  const merged = new Promise((res) => s.fixer.once('merged', res));
  await s.fixer.mergeTick();
  await merged;
  assert.ok(s.gh.calls.some((c) => c[0] === 'merge' && c[1] === prNumber));
});

test('a conflict is redone once on the new main, then needs help', async () => {
  const s = setup();
  s.gh.pulls[5] = { number: 5, state: 'open', mergeable: false, head: { sha: 'x' } };
  s.gh.pulls.checks = 'success';
  assert.equal(await s.fixer.tryMerge(s.cfg.apps[0], s.issues[7], 5), 'redo');
  assert.equal(labels.stateOf(s.issues[7].labels), 'approved');
  assert.equal(await s.fixer.tryMerge(s.cfg.apps[0], s.issues[7], 5), 'conflict', 'same commit is not handled twice');
  s.gh.pulls[5].head.sha = 'y'; // the redo still conflicts
  assert.equal(await s.fixer.tryMerge(s.cfg.apps[0], s.issues[7], 5), 'conflict');
  assert.equal(labels.stateOf(s.issues[7].labels), 'needsHelp');
  assert.match(s.gh.calls.filter((c) => c[0] === 'comment').pop()[2], /Try again/);
  s.gh.pulls[5].mergeable = null;
  s.gh.pulls[5].head.sha = 'z';
  assert.equal(await s.fixer.tryMerge(s.cfg.apps[0], s.issues[7], 5), 'waiting');
});

test('without auto-merge a passing PR waits for the user', async () => {
  const s = setup({ autoMerge: false });
  s.gh.pulls[5] = { number: 5, state: 'open', mergeable: true, head: { sha: 'x' } };
  s.gh.pulls.checks = 'success';
  assert.equal(await s.fixer.tryMerge(s.cfg.apps[0], s.issues[7], 5), 'ready');
  assert.ok(!s.gh.calls.some((c) => c[0] === 'merge'));
});

test('failed GitHub checks get one engine fix on the same branch, then needs help', async () => {
  let n = 0;
  const s = setup({ engine: (o) => { fs.writeFileSync(path.join(o.cwd, `f${n++}.txt`), '1'); return { ok: true, text: 'fixed' }; } });
  s.gh.failedChecks = async () => [{ name: 'e2e', log: 'Expected: <= 386' }];
  await s.fixer.tick(); // first fix opens the PR
  const pr = s.fixer.memory['josh/app#7'].pr;
  Object.assign(s.gh.pulls[pr], { state: 'open', mergeable: true, head: { sha: 'aaa' } });
  s.gh.pulls.checks = 'failure';

  assert.equal(await s.fixer.tryMerge(s.cfg.apps[0], s.issues[7], pr), 'retrying');
  await s.fixer.drain();
  const ciRun = s.engineRuns[s.engineRuns.length - 1];
  assert.match(ciRun.prompt, /GitHub's checks failed/);
  assert.match(ciRun.prompt, /Expected: <= 386/);
  const branchFiles = sh(s.repos.root, '--git-dir', s.repos.remote, 'ls-tree', '--name-only', 'factory/issue-7');
  assert.match(branchFiles, /f0\.txt/); // first fix kept
  assert.match(branchFiles, /f1\.txt/); // CI fix added on top
  assert.equal(labels.stateOf(s.issues[7].labels), 'prOpen');

  s.gh.pulls[pr].head.sha = 'bbb'; // checks fail again on the new commit
  assert.equal(await s.fixer.tryMerge(s.cfg.apps[0], s.issues[7], pr), 'failed');
  assert.equal(labels.stateOf(s.issues[7].labels), 'needsHelp');
  assert.match(s.gh.calls.filter((c) => c[0] === 'comment').pop()[2], /still fail/);
});

test('a dirty working copy from an interrupted run does not block the next ticket', async () => {
  const s = setup({ engine: (o) => { fs.writeFileSync(path.join(o.cwd, 'app.js'), 'changed'); return { ok: true, text: '' }; } });
  const dir = await s.fixer.prepareWorkspace(s.cfg.apps[0], 'factory/issue-1');
  fs.writeFileSync(path.join(dir, 'app.js'), 'half-finished edit');
  await s.fixer.tick();
  assert.equal(labels.stateOf(s.issues[7].labels), 'prOpen');
});

test('stale claims from a previous run go back to approved', async () => {
  const s = setup();
  s.issues[7].labels = [{ name: 'factory' }, { name: 'factory:working' }];
  s.fixer.remember('josh/app', 7, { claimed: true });
  await s.fixer.releaseStaleClaims();
  assert.equal(labels.stateOf(s.issues[7].labels), 'approved');
  assert.equal(s.fixer.memory['josh/app#7'].claimed, false);
});

test('parseFixSummary reads the title and bullets, or falls back', () => {
  assert.deepEqual(parseFixSummary('blah\nPR_TITLE: "Add copy and paste."\nSUMMARY:\n- One\n* Two\nnot a bullet'), { title: 'Add copy and paste', bullets: ['- One', '- Two'] });
  assert.deepEqual(parseFixSummary('just words'), { title: null, bullets: [] });
});

test('a PR without a summary block uses the ticket title', async () => {
  const s = setup({ engine: (o) => { fs.writeFileSync(path.join(o.cwd, 'q.txt'), '1'); return { ok: true, text: 'changed things' }; } });
  await s.fixer.tick();
  const pr = s.gh.calls.find((c) => c[0] === 'pr')[1];
  assert.equal(pr.title, 'Make it blue');
  assert.match(pr.body, /changed things/);
});

test('checks come from the repo CI workflow when there is one', () => {
  const dir = tmpdir();
  fs.mkdirSync(path.join(dir, '.github', 'workflows'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.github', 'workflows', 'ci.yml'), [
    'jobs:', '  check:', '    steps:',
    '      - run: npm ci', '      - run: npm run typecheck', '      - run: npm run lint', '      - run: npm run format:check',
    '      - run: npm test', '      - run: npm run build', '      - run: npx playwright install --with-deps chromium',
    '      - run: npm run test:e2e', '      - run: npm run dev', '      - run: |', '          echo multi-line',
    '  screens:', '    continue-on-error: true', '    steps:', '      - run: npx playwright test tests/e2e/screens.spec.ts',
    '  smoke:', '    steps:', '      - run: npx playwright test tests/smoke', '      - run: npm test',
  ].join('\n'));
  assert.deepEqual(checksFromWorkflows(dir), [
    'npm run typecheck', 'npm run lint', 'npm run format:check', 'npm test', 'npm run build', 'npm run test:e2e',
    'npx playwright test tests/smoke',
  ]);
  assert.deepEqual(checksFromWorkflows(tmpdir()), []);
});

test('needsPlaywright spots e2e scripts', () => {
  assert.equal(needsPlaywright(['npm run test:e2e'], { scripts: { 'test:e2e': 'playwright test' } }), true);
  assert.equal(needsPlaywright(['npm test'], { scripts: { test: 'vitest' } }), false);
  assert.equal(needsPlaywright(['npx playwright test x'], null), true);
});

test('two tickets run side by side in separate copies of the repo', async () => {
  let active = 0;
  let peak = 0;
  const s = setup({
    engine: async (o) => {
      active++; peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 150));
      fs.writeFileSync(path.join(o.cwd, `t${o.issue}.txt`), '1');
      active--;
      return { ok: true, text: `PR_TITLE: Ticket ${o.issue}\nSUMMARY:\n- done` };
    },
  });
  s.issues[8] = { number: 8, title: 'Second', body: 'b', labels: [{ name: 'factory' }, { name: 'factory:approved' }] };
  s.cfg.settings.parallelTickets = 2;
  await s.fixer.tick();
  assert.equal(peak, 2);
  const dirs = s.engineRuns.map((r) => r.cwd);
  assert.notEqual(dirs[0], dirs[1]);
  assert.equal(labels.stateOf(s.issues[7].labels), 'prOpen');
  assert.equal(labels.stateOf(s.issues[8].labels), 'prOpen');
});

test('npm install is skipped when dependencies have not changed', async () => {
  const s = setup();
  const installs = [];
  s.fixer.shell = async (cmd, opts) => { if (cmd.startsWith('npm install')) { installs.push(cmd); fs.mkdirSync(path.join(opts.cwd, 'node_modules'), { recursive: true }); } return { code: 0, stdout: '', stderr: '' }; };
  const dir = await s.fixer.prepareWorkspace(s.cfg.apps[0], 'b1');
  assert.equal(await s.fixer.installIfNeeded(dir), true);
  assert.equal(await s.fixer.installIfNeeded(dir), false);
  fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"app","version":"2"}');
  assert.equal(await s.fixer.installIfNeeded(dir), true);
  assert.equal(installs.length, 2);
});

test('small tickets use the fast model and the project brief goes in the prompt', async () => {
  const s = setup({ engine: (o) => { fs.writeFileSync(path.join(o.cwd, 'm.txt'), '1'); return { ok: true, text: '' }; } });
  s.cfg.settings.fastModel = 'sonnet';
  s.issues[7].labels.push({ name: 'size:small' });
  s.fixer.briefs = { generate: async () => '## Map\n- src/canvas: the canvas' };
  await s.fixer.tick();
  assert.equal(s.engineRuns[0].model, 'sonnet');
  assert.match(s.engineRuns[0].prompt, /Project brief[\s\S]*src\/canvas: the canvas/);
});

test('slow checks are left to GitHub unless full local checks are on', () => {
  const s = setup();
  const dir = tmpdir();
  fs.mkdirSync(path.join(dir, '.github', 'workflows'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.github', 'workflows', 'ci.yml'), 'jobs:\n  a:\n    steps:\n      - run: npm run lint\n      - run: npm test\n      - run: npm run build\n      - run: npm run test:e2e\n');
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { lint: 'eslint', test: 'vitest', build: 'vite build', 'test:e2e': 'playwright test' } }));
  const app = { ...s.cfg.apps[0], checkCommand: '' };
  assert.deepEqual(s.fixer.checksFor(app, dir), ['npm run lint', 'npm test']);
  s.cfg.settings.fullLocalChecks = true;
  assert.deepEqual(s.fixer.checksFor(app, dir), ['npm run lint', 'npm test', 'npm run build', 'npm run test:e2e']);
});
