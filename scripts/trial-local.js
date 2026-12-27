#!/usr/bin/env node
// Opt-in disposable local trial. It intentionally has no fake engine: when
// enabled it calls the installed Codex CLI through the production engineRunner.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Fixer } = require('../src/main/fixer');
const { runFile, run } = require('../src/main/shell');
const { UsageLedger } = require('../src/main/efficiency');

if (!process.argv.includes('--live-codex')) {
  console.error('Refusing to invoke Codex. Usage: node scripts/trial-local.js --live-codex');
  process.exitCode = 2;
  return;
}
function tmp(prefix) { return fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), prefix)); }
function git(cwd, ...args) { return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'Factory trial', GIT_AUTHOR_EMAIL: 'factory-trial@example.invalid', GIT_COMMITTER_NAME: 'Factory trial', GIT_COMMITTER_EMAIL: 'factory-trial@example.invalid' } }).trim(); }
function isLocalRemote(value, root) { const resolved = path.resolve(value); return !/^[a-z]+:\/\//i.test(value) && (resolved === root || resolved.startsWith(`${root}${path.sep}`)); }

async function main() {
  if ((await run('command -v codex', { timeoutMs: 10_000 })).code !== 0) throw new Error('Codex is not installed or not on PATH. Nothing was created outside the disposable trial.');
  const root = tmp('factory-live-codex-'); const remote = path.join(root, 'origin.git'); const seed = path.join(root, 'seed'); const userApp = path.join(root, 'user-app'); const dataDir = path.join(root, 'factory-data');
  git(root, 'init', '--bare', '--initial-branch=main', remote); git(root, 'clone', '-q', remote, seed);
  fs.writeFileSync(path.join(seed, 'package.json'), JSON.stringify({ name: 'factory-live-trial', private: true, scripts: { test: 'node --test' } }, null, 2));
  fs.writeFileSync(path.join(seed, 'app.js'), 'function increment(value) { return value; }\nmodule.exports = { increment };\n');
  fs.writeFileSync(path.join(seed, 'app.test.js'), "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { increment } = require('./app');\ntest('increments once', () => assert.equal(increment(1), 2));\n");
  git(seed, 'add', '-A'); git(seed, 'commit', '-m', 'fixture'); git(seed, 'push', '-q', 'origin', 'main'); git(root, 'clone', '-q', remote, userApp);
  const issue = { number: 1, title: 'Correct increment helper', body: 'Update `app.js` so increment adds exactly one. Keep the dependency-free node:test acceptance test passing.', labels: [{ name: 'factory' }, { name: 'factory:approved' }, { name: 'engine:codex' }] };
  const calls = []; const pulls = {};
  const gh = { listIssues: async () => [issue], getIssue: async () => issue, setIssueLabels: async (_r, _n, labels) => { issue.labels = labels; }, comment: async () => {}, api: async () => [], createPull: async (_r, p) => { const pr = { number: 1, state: 'open', head: { sha: 'local' }, html_url: 'memory://local-pr/1', ...p }; pulls[1] = pr; calls.push('pr'); return pr; }, getPull: async () => pulls[1], checksState: async () => 'success', mergePull: async () => { calls.push('merge'); return { merged: true }; } };
  const config = { apps: [{ id: 'trial', name: 'Disposable trial', path: userApp, repo: 'local/trial', branch: 'main', engine: 'codex' }], settings: { defaultEngine: 'codex', customEngines: [], autoApprove: false, autoMerge: false, allowAlternateEngine: false, requireDiffReview: true, fixerPaused: false, ticketAttemptLimit: 3, ticketOutputBudget: 20000 } };
  const fixer = new Fixer({ getConfig: () => config, gh, dataDir, tickets: { localScreenshot: () => null, refresh: () => {} }, ghCli: async (args) => {
    const target = args[3]; git(root, 'clone', '-q', remote, target);
    const hooks = path.join(target, '.git', 'factory-local-hooks'); fs.mkdirSync(hooks, { recursive: true });
    const prePush = path.join(hooks, 'pre-push');
    fs.writeFileSync(prePush, `#!/bin/sh\ncase "$2" in\n  ${root}/*) exit 0 ;;\n  *) echo "Factory trial blocks non-local push: $2" >&2; exit 1 ;;\nesac\n`, { mode: 0o755 });
    git(target, 'config', 'core.hooksPath', hooks);
    return { code: 0, stdout: '', stderr: '' };
  }, exec: (args, opts) => runFile('git', ['-c', 'user.name=Factory trial', '-c', 'user.email=factory-trial@example.invalid', ...args], opts), shell: (command, opts) => command.startsWith('npm install') ? Promise.resolve({ code: 0, stdout: '', stderr: '' }) : run(command, opts), installed: async () => ({ codex: true }), ledger: new UsageLedger(dataDir) });
  await fixer.tick();
  const workspace = fixer.workspace(config.apps[0], 0, 'factory/issue-1'); const origin = git(workspace, 'remote', 'get-url', 'origin');
  const remotes = git(workspace, 'remote').split('\n').filter(Boolean).map((name) => ({ name, url: git(workspace, 'remote', 'get-url', name) }));
  if (!isLocalRemote(origin, root) || remotes.some(({ url }) => !isLocalRemote(url, root))) throw new Error(`Unsafe remote detected: ${JSON.stringify(remotes)}`);
  const changedFiles = git(root, '--git-dir', remote, 'diff', '--name-only', 'main', 'factory/issue-1').split('\n').filter(Boolean);
  const usage = fixer.ledger.ticket('local/trial', 1);
  const branchChangedOnlyApp = changedFiles.length === 1 && changedFiles[0] === 'app.js';
  const bothCallsRecorded = usage.paidAttempts === 2 && usage.stageAttempts.fix === 1 && usage.stageAttempts.review === 1;
  const evidence = { workspace, stages: usage.stageAttempts, review: fixer.memory['local/trial#1']?.reviewVerdict || 'not-clean', changedFiles, branchChangedOnlyApp, bothCallsRecorded, tests: (await run('npm test', { cwd: workspace })).code === 0, mainUnchanged: git(root, '--git-dir', remote, 'show', 'main:app.js').includes('return value;'), merges: calls.filter((x) => x === 'merge').length, verdict: 'manual review required; no auto-merge' };
  console.log(JSON.stringify(evidence, null, 2));
  if (!evidence.branchChangedOnlyApp || !evidence.bothCallsRecorded || !evidence.tests || evidence.review !== 'clean' || !evidence.mainUnchanged || evidence.merges !== 0) process.exitCode = 1;
}
main().catch((err) => { console.error(`Trial failed safely: ${err.message}`); process.exitCode = 1; });
