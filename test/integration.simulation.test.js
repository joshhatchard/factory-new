// End-to-end verification of the production Fixer path.  It uses only a
// disposable local bare Git remote, an in-memory ticket/PR transport, and a
// fake `codex` executable; it never contacts GitHub or a model provider.
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Fixer } = require('../src/main/fixer');
const { UsageLedger } = require('../src/main/efficiency');
const { run, runFile } = require('../src/main/shell');
const { runEngine } = require('../src/main/engineRunner');
// Never read this Mac's real Codex model list.
process.env.CODEX_HOME = require('node:path').join(__dirname, 'no-codex-home');

function temp(prefix) { return fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), prefix)); }
function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'Factory test', GIT_AUTHOR_EMAIL: 'factory-test@example.invalid', GIT_COMMITTER_NAME: 'Factory test', GIT_COMMITTER_EMAIL: 'factory-test@example.invalid' } }).trim();
}

function localTransport(issue) {
  const calls = []; let nextPr = 1; const pulls = {};
  return {
    calls, pulls,
    listIssues: async () => [issue], getIssue: async () => issue,
    setIssueLabels: async (_repo, _number, labels) => { issue.labels = labels; calls.push(['labels', labels]); },
    comment: async (_repo, _number, body) => calls.push(['comment', body]), api: async () => [],
    createPull: async (_repo, pull) => { const pr = { number: nextPr++, state: 'open', head: { sha: 'local' }, html_url: `memory://pull/${nextPr - 1}`, ...pull }; pulls[pr.number] = pr; calls.push(['pr', pr]); return pr; },
    getPull: async (_repo, number) => pulls[number], checksState: async () => 'success',
    mergePull: async (_repo, number) => { calls.push(['merge', number]); return { merged: true }; },
  };
}

function writeFakeCodex(bin, stateFile) {
  const source = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const prompt = fs.readFileSync(0, 'utf8');
const stateFile = process.env.FACTORY_SIM_STATE;
const state = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, 'utf8')) : { calls: [] };
const review = process.argv.includes('read-only');
if (review) {
  state.calls.push('review');
  console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'REVIEW: clean' } }));
} else {
  const repair = /failed|Fix the failure/.test(prompt);
  state.calls.push(repair ? 'retry' : 'fix');
  fs.writeFileSync(path.join(process.cwd(), 'app.js'), repair ? 'function increment(value) { return value + 1; }\\nmodule.exports = { increment };\\n' : 'function increment(value) { return value + 2; }\\nmodule.exports = { increment };\\n');
  console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'PR_TITLE: Correct increment helper\\nSUMMARY:\\n- Corrected the increment result.' } }));
}
console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 11, output_tokens: 7, cached_input_tokens: 2 } }));
fs.writeFileSync(stateFile, JSON.stringify(state));
`;
  fs.writeFileSync(bin, source, { mode: 0o755 });
}

function fixture(root) {
  const remote = path.join(root, 'origin.git'); const seed = path.join(root, 'seed'); const app = path.join(root, 'user-app');
  git(root, 'init', '--bare', '--initial-branch=main', remote);
  git(root, 'clone', '-q', remote, seed);
  fs.writeFileSync(path.join(seed, 'package.json'), JSON.stringify({ name: 'increment-fixture', private: true, scripts: { test: 'node --test' } }, null, 2));
  fs.writeFileSync(path.join(seed, 'app.js'), 'function increment(value) { return value; }\nmodule.exports = { increment };\n');
  fs.writeFileSync(path.join(seed, 'app.test.js'), "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { increment } = require('./app');\ntest('increments once', () => assert.equal(increment(1), 2));\n");
  git(seed, 'add', '-A'); git(seed, 'commit', '-m', 'fixture'); git(seed, 'push', '-q', 'origin', 'main');
  git(root, 'clone', '-q', remote, app);
  return { remote, app };
}

test('offline Fixer simulation repairs checks, reviews exactly, persists usage, and never merges', async () => {
  const root = temp('factory-integration-'); const { remote, app } = fixture(root);
  const dataDir = path.join(root, 'factory-data'); const binDir = path.join(root, 'bin'); fs.mkdirSync(binDir);
  const stateFile = path.join(root, 'fake-codex.json'); writeFakeCodex(path.join(binDir, 'codex'), stateFile);
  const issue = { number: 42, title: 'Correct increment helper', body: 'Update `app.js` so increment adds exactly one.', labels: [{ name: 'factory' }, { name: 'factory:approved' }, { name: 'engine:codex' }] };
  const gh = localTransport(issue);
  const checkRuns = [];
  const config = { apps: [{ id: 'fixture', name: 'Fixture', path: app, repo: 'local/fixture', branch: 'main', engine: 'codex', checkCommand: 'node --test app.test.js' }], settings: { defaultEngine: 'codex', customEngines: [], autoApprove: false, autoMerge: false, allowAlternateEngine: false, requireDiffReview: true, fixerPaused: false, ticketAttemptLimit: 5, ticketOutputBudget: 1000 } };
  const previousState = process.env.FACTORY_SIM_STATE;
  process.env.FACTORY_SIM_STATE = stateFile;
  try {
    const fixer = new Fixer({
      getConfig: () => config, gh, dataDir, tickets: { localScreenshot: () => null, refresh: () => {} },
      ghCli: async (args) => { const target = args[3]; return { code: 0, stdout: '', stderr: (() => { git(root, 'clone', '-q', remote, target); return ''; })() }; },
      exec: (args, opts) => require('../src/main/shell').runFile('git', ['-c', 'user.name=Factory test', '-c', 'user.email=factory-test@example.invalid', ...args], opts),
      // The fixture has no dependencies.  Keep installation offline while all
      // actual acceptance commands are run by the production shell runner.
      shell: async (command, opts) => {
        if (command.startsWith('npm install')) return { code: 0, stdout: '', stderr: '' };
        // Run the real acceptance process in the requested disposable cwd.
        // `run` intentionally uses a login shell, whose local startup files
        // may change directory; that would test this checkout instead.
        const result = command === 'node --test app.test.js'
          ? await runFile(process.execPath, ['--test', 'app.test.js'], { ...opts, env: { ...opts.env, NODE_TEST_CONTEXT: undefined } })
          : await run(command, opts);
        checkRuns.push({ command, cwd: opts.cwd, code: result.code }); return result;
      },
      installed: async () => ({ codex: true }), ledger: new UsageLedger(dataDir),
      // Keep engineRunner itself in the path under test. Only the executable
      // is swapped for the deterministic local fixture, avoiding login-shell
      // PATH startup files that could otherwise select a real Codex binary.
      runEngineFn: (options) => runEngine({ ...options, runner: (command, opts) => run(command.replace(/^codex /, `${path.join(binDir, 'codex')} `), opts) }),
    });
    await fixer.tick();
    const memory = fixer.memory['local/fixture#42'];
    assert.equal(memory.reviewVerdict, 'clean');
    assert.equal(memory.reviewedSha, memory.checkpointHead, 'review must match the pushed head');
    assert.deepEqual(JSON.parse(fs.readFileSync(stateFile, 'utf8')).calls, ['fix', 'retry', 'review'], JSON.stringify(checkRuns));
    assert.deepEqual(checkRuns.map(({ command, code }) => ({ command, code })), [{ command: 'node --test app.test.js', code: 1 }, { command: 'node --test app.test.js', code: 0 }]);
    assert.equal(gh.calls.filter(([kind]) => kind === 'merge').length, 0);
    assert.equal(gh.calls.filter(([kind]) => kind === 'pr').length, 1);
    assert.equal(git(root, '--git-dir', remote, 'show', 'main:app.js').includes('value + 1'), false, 'main must remain unchanged');
    assert.match(git(root, '--git-dir', remote, 'show', 'factory/issue-42:app.js'), /value \+ 1/);
    const workspace = fixer.workspace(config.apps[0], 0, 'factory/issue-42');
    assert.equal((await run('npm test', { cwd: workspace })).code, 0);
    assert.equal((await run('git diff --check origin/main...HEAD', { cwd: workspace })).code, 0);
    const usage = fixer.ledger.ticket('local/fixture', 42);
    assert.deepEqual(usage.stageAttempts, { fix: 1, retry: 1, review: 1 });
    assert.equal(usage.paidAttempts, 3);
    // Re-open from the persisted ledger/memory as a restart would. A stale
    // review is observable evidence and cannot result in a merge while the
    // explicitly disabled auto-merge setting remains disabled.
    const restarted = new Fixer({ getConfig: () => config, gh, dataDir, tickets: { refresh: () => {} }, installed: async () => ({ codex: true }) });
    restarted.remember('local/fixture', 42, { reviewedSha: 'stale-head', reviewVerdict: 'clean' });
    assert.notEqual(restarted.memory['local/fixture#42'].reviewedSha, restarted.memory['local/fixture#42'].checkpointHead);
    await restarted.mergeTick();
    assert.equal(gh.calls.filter(([kind]) => kind === 'merge').length, 0, 'autoMerge=false blocks stale or clean reviews alike');
  } finally {
    if (previousState == null) delete process.env.FACTORY_SIM_STATE; else process.env.FACTORY_SIM_STATE = previousState;
  }
});
