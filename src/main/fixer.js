// The fix loop: picks up approved tickets, has an engine fix them in a
// separate working clone, runs checks, opens a PR, and (if Auto-merge is on)
// merges it once checks pass.
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const labels = require('./labels');
const engines = require('./engines');
const { runFile, run } = require('./shell');
const { runEngine } = require('./engineRunner');

const NO_TEST_SCRIPT = /no test specified/;

function detectChecks(pkg) {
  const scripts = (pkg && pkg.scripts) || {};
  const cmds = [];
  if (scripts.test && !NO_TEST_SCRIPT.test(scripts.test)) cmds.push('npm test');
  if (scripts.lint) cmds.push('npm run lint');
  if (scripts.typecheck) cmds.push('npm run typecheck');
  return cmds;
}

function branchFor(number) {
  return `factory/issue-${number}`;
}

function tail(text, lines = 60) {
  return String(text || '').trim().split('\n').slice(-lines).join('\n');
}

function fixPrompt({ issue, screenshot, checks }) {
  return [
    `Fix GitHub issue #${issue.number} in this repository.`,
    '',
    `Title: ${issue.title}`,
    '',
    issue.body || '',
    '',
    screenshot ? `A screenshot of what the owner pointed at is at: ${screenshot}` : '',
    '',
    'Rules:',
    '- Make the smallest change that fully solves the issue. Match the existing code style.',
    '- Do not commit, push, or create branches; the factory does that.',
    '- Do not change unrelated files, CI config, or lockfiles unless the issue needs it.',
    checks.length ? `- When done, these checks must pass: ${checks.join(', ')}. Run them and fix any failures.` : '',
    '- Finish with a short plain-English summary of what you changed.',
  ].filter((l) => l !== null).join('\n');
}

class Fixer extends EventEmitter {
  constructor({
    getConfig, gh, dataDir, tickets,
    exec = (args, opts) => runFile('git', args, opts),
    shell = run,
    ghCli = (args, opts) => runFile('gh', args, opts),
    runEngineFn = runEngine,
    installed = null,
  }) {
    super();
    Object.assign(this, { getConfig, gh, dataDir, tickets, exec, shell, ghCli, runEngineFn });
    this.installed = installed; // async () => {engineId: bool}
    this.current = null; // {appId, number, title, engine, step}
    this.log = [];
    this.lastError = null;
    this.timer = null;
    this.stateFile = path.join(dataDir, 'fixer.json');
    this.memory = this.loadMemory(); // `${repo}#${n}` -> {branch, pr, claimed}
  }

  loadMemory() {
    try { return JSON.parse(fs.readFileSync(this.stateFile, 'utf8')); } catch { return {}; }
  }

  saveMemory() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.writeFileSync(this.stateFile, JSON.stringify(this.memory, null, 2));
  }

  remember(repo, number, patch) {
    const key = `${repo}#${number}`;
    this.memory[key] = { ...(this.memory[key] || {}), ...patch };
    this.saveMemory();
  }

  note(line) {
    const entry = { t: Date.now(), line: String(line) };
    this.log.push(entry);
    if (this.log.length > 500) this.log.splice(0, this.log.length - 500);
    this.emit('log', entry);
  }

  step(s) {
    if (this.current) this.current.step = s;
    this.note(`· ${s}`);
    this.emit('change');
  }

  workspace(app) {
    return path.join(this.dataDir, 'workspaces', app.repo.replace('/', '__'));
  }

  async git(args, cwd) {
    const r = await this.exec(args, { cwd, timeoutMs: 10 * 60 * 1000 });
    if (r.code !== 0) throw new Error(`git ${args.join(' ')}: ${(r.stderr || r.stdout).trim().slice(0, 300)}`);
    return r.stdout.trim();
  }

  async prepareWorkspace(app, branch) {
    const dir = this.workspace(app);
    if (!fs.existsSync(path.join(dir, '.git'))) {
      fs.mkdirSync(path.dirname(dir), { recursive: true });
      const r = await this.ghCli(['repo', 'clone', app.repo, dir], { timeoutMs: 15 * 60 * 1000 });
      if (r.code !== 0) throw new Error(`Could not clone ${app.repo}: ${(r.stderr || r.stdout).trim()}`);
    }
    const base = app.branch || 'main';
    await this.git(['fetch', '--quiet', 'origin', base], dir);
    await this.git(['checkout', '--quiet', '-B', branch, `origin/${base}`], dir);
    await this.git(['reset', '--quiet', '--hard', `origin/${base}`], dir);
    await this.git(['clean', '-fdq', '-e', 'node_modules'], dir);
    return dir;
  }

  checksFor(app, dir) {
    if (app.checkCommand) return [app.checkCommand];
    try {
      return detectChecks(JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')));
    } catch {
      return [];
    }
  }

  async runChecks(checks, dir) {
    for (const cmd of checks) {
      this.note(`$ ${cmd}`);
      const r = await this.shell(cmd, { cwd: dir, timeoutMs: 20 * 60 * 1000, env: { CI: '1' } });
      if (r.code !== 0) return { ok: false, command: cmd, output: tail(r.stdout + '\n' + r.stderr, 80) };
    }
    return { ok: true };
  }

  engineFor(app, issue) {
    const settings = this.getConfig().settings;
    return labels.engineOf(issue.labels) || app.engine || settings.defaultEngine;
  }

  async setState(app, number, state, message) {
    const issue = await this.gh.getIssue(app.repo, number);
    await this.gh.setIssueLabels(app.repo, number, labels.withState(issue.labels, state));
    if (message) await this.gh.comment(app.repo, number, message);
  }

  // Find the oldest approved ticket across all apps.
  async nextTicket() {
    for (const app of this.getConfig().apps) {
      if (!app.repo) continue;
      let items;
      try {
        items = await this.gh.listIssues(app.repo, labels.STATES.approved);
      } catch (err) {
        this.lastError = err.message;
        continue;
      }
      items.sort((a, b) => a.number - b.number);
      if (items.length) return { app, issue: items[0] };
    }
    return null;
  }

  async work(app, issue) {
    const settings = this.getConfig().settings;
    const engineId = this.engineFor(app, issue);
    const engine = engines.find(engineId, settings.customEngines);
    this.current = { appId: app.id, number: issue.number, title: issue.title, engine: engine?.name || engineId, step: 'Starting' };
    this.emit('change');
    const branch = branchFor(issue.number);
    this.remember(app.repo, issue.number, { claimed: true, branch });

    try {
      if (!engine) throw new UserFacing(`Engine "${engineId}" is not set up in the factory.`);
      if (this.installed) {
        const have = await this.installed();
        if (!have[engineId]) throw new UserFacing(`${engine.name} is not installed on this Mac, so nothing was changed.`);
      }
      await this.setState(app, issue.number, 'working', `Factory: ${engine.name} is working on this on branch \`${branch}\`.`);

      this.step('Preparing a clean copy of the repo');
      const dir = await this.prepareWorkspace(app, branch);
      if (fs.existsSync(path.join(dir, 'package.json'))) {
        this.step('Installing dependencies');
        const r = await this.shell('npm install --no-audit --no-fund', { cwd: dir, timeoutMs: 20 * 60 * 1000 });
        if (r.code !== 0) throw new UserFacing(`npm install failed in the factory's copy:\n\n\`\`\`\n${tail(r.stderr || r.stdout, 30)}\n\`\`\``);
      }

      const checks = this.checksFor(app, dir);
      const shot = this.tickets?.localScreenshot(issue) || null;
      const shotRef = shot ? engines.screenshotRef(engineId, shot) : null;
      const engineOpts = {
        engineId, mode: 'fix', cwd: dir, screenshot: shot, addDirs: shot ? [path.dirname(shot)] : [],
        customEngines: settings.customEngines, issue: issue.number, repo: app.repo,
        workDir: path.join(this.dataDir, 'runs'), onLine: (l) => this.note(l),
      };

      this.step(`${engine.name} is fixing it`);
      let res = await this.runEngineFn({ ...engineOpts, prompt: fixPrompt({ issue, screenshot: shotRef, checks }) });
      if (!res.ok) throw new UserFacing(`${engine.name} stopped with an error:\n\n\`\`\`\n${tail(res.stderr || res.text || res.error, 30)}\n\`\`\``);
      let summary = tail(res.text, 25);

      const changed = await this.git(['status', '--porcelain'], dir);
      if (!changed) throw new UserFacing(`${engine.name} finished without changing any files.\n\n${summary}`);

      let checkResult = { ok: true };
      if (checks.length) {
        this.step('Running checks');
        checkResult = await this.runChecks(checks, dir);
        if (!checkResult.ok) {
          this.step(`Checks failed, asking ${engine.name} to fix them`);
          res = await this.runEngineFn({
            ...engineOpts,
            prompt: `${fixPrompt({ issue, screenshot: shotRef, checks })}\n\nYour first attempt is in the working tree, but \`${checkResult.command}\` failed:\n\n${checkResult.output}\n\nFix the failure.`,
          });
          if (res.ok) summary = tail(res.text, 25);
          this.step('Running checks again');
          checkResult = await this.runChecks(checks, dir);
        }
      }

      this.step('Committing and pushing');
      await this.git(['add', '-A'], dir);
      await this.git(['commit', '--quiet', '-m', `Fix #${issue.number}: ${issue.title}\n\nMade by ${engine.name} via Factory.`], dir);
      await this.git(['push', '--quiet', '--force', '-u', 'origin', branch], dir);

      if (!checkResult.ok) {
        throw new UserFacing(
          `The change is on branch \`${branch}\`, but \`${checkResult.command}\` still fails, so no PR was opened:\n\n\`\`\`\n${tail(checkResult.output, 30)}\n\`\`\``,
        );
      }

      this.step('Opening a pull request');
      const pr = await this.openPull(app, issue, branch, { engine: engine.name, summary, checks });
      this.remember(app.repo, issue.number, { pr: pr.number, claimed: false });
      await this.setState(app, issue.number, 'prOpen', `Factory opened ${pr.html_url}`);
      this.note(`PR #${pr.number} opened for #${issue.number}`);
      this.emit('pr', { app, issue, pr });
      return pr;
    } catch (err) {
      const msg = err instanceof UserFacing ? err.message : `Factory hit an error: ${err.message}`;
      this.lastError = msg;
      this.note(msg);
      this.remember(app.repo, issue.number, { claimed: false });
      try { await this.setState(app, issue.number, 'needsHelp', msg); } catch {}
      return null;
    } finally {
      this.current = null;
      this.emit('change');
      this.tickets?.refresh(app.id);
    }
  }

  async openPull(app, issue, branch, { engine, summary, checks }) {
    const owner = app.repo.split('/')[0];
    const existing = await this.gh.api(`repos/${app.repo}/pulls?state=open&head=${owner}:${encodeURIComponent(branch)}`);
    if (existing && existing.length) return existing[0];
    const body = [
      `Fixes #${issue.number}`,
      '',
      `Made by ${engine} via Factory.`,
      '',
      '## Summary',
      '',
      summary || '(no summary)',
      '',
      checks.length ? `Checks passed locally: ${checks.map((c) => `\`${c}\``).join(', ')}` : 'No local checks found in package.json.',
    ].join('\n');
    return this.gh.createPull(app.repo, { title: `Fix #${issue.number}: ${issue.title}`, body, head: branch, base: app.branch || 'main' });
  }

  // For tickets with an open PR: merge when Auto-merge is on and checks pass.
  async mergeTick() {
    const { apps, settings } = this.getConfig();
    if (!settings.autoMerge) return;
    for (const app of apps) {
      if (!app.repo) continue;
      let items;
      try { items = await this.gh.listIssues(app.repo, labels.STATES.prOpen); } catch { continue; }
      for (const issue of items) {
        const mem = this.memory[`${app.repo}#${issue.number}`];
        if (!mem || !mem.pr) continue; // only PRs this factory opened
        try {
          await this.tryMerge(app, issue, mem.pr);
        } catch (err) {
          this.note(`Auto-merge check for #${issue.number} failed: ${err.message}`);
        }
      }
    }
  }

  async tryMerge(app, issue, prNumber) {
    const pr = await this.gh.getPull(app.repo, prNumber);
    if (pr.merged) return 'merged';
    if (pr.state !== 'open') return 'closed';
    if (pr.mergeable === null) return 'waiting'; // GitHub is still working it out
    if (pr.mergeable === false) {
      await this.setState(app, issue.number, 'needsHelp', `PR #${prNumber} has merge conflicts, so Factory did not merge it.`);
      return 'conflict';
    }
    const checks = await this.gh.checksState(app.repo, pr.head.sha);
    if (checks === 'pending') return 'waiting';
    if (checks === 'failure') {
      await this.setState(app, issue.number, 'needsHelp', `GitHub checks failed on PR #${prNumber}, so Factory did not merge it.`);
      return 'failed';
    }
    await this.gh.mergePull(app.repo, prNumber);
    this.note(`Merged PR #${prNumber} (fixes #${issue.number})`);
    this.emit('merged', { app, issue, prNumber });
    return 'merged';
  }

  // Tickets this Mac claimed before a crash or quit go back in the queue.
  async releaseStaleClaims() {
    for (const [key, mem] of Object.entries(this.memory)) {
      if (!mem.claimed) continue;
      const [repo, n] = key.split('#');
      const app = this.getConfig().apps.find((a) => a.repo === repo);
      if (!app) continue;
      try {
        const issue = await this.gh.getIssue(repo, Number(n));
        if (labels.stateOf(issue.labels) === 'working') {
          await this.gh.setIssueLabels(repo, Number(n), labels.withState(issue.labels, 'approved'));
        }
      } catch {}
      this.remember(repo, n, { claimed: false });
    }
  }

  async tick() {
    if (this.ticking) return;
    this.ticking = true;
    try {
      await this.mergeTick();
      if (this.getConfig().settings.fixerPaused || this.current) return;
      const next = await this.nextTicket();
      if (next) await this.work(next.app, next.issue);
    } finally {
      this.ticking = false;
    }
  }

  start(intervalMs = 30000) {
    this.stop();
    const loop = async () => {
      await this.tick().catch((err) => this.note(`Fix loop error: ${err.message}`));
      this.timer = setTimeout(loop, intervalMs);
    };
    this.releaseStaleClaims().finally(() => (this.timer = setTimeout(loop, 3000)));
  }

  stop() {
    clearTimeout(this.timer);
    this.timer = null;
  }

  state() {
    return { fixer: { current: this.current, lastError: this.lastError, log: this.log.slice(-200) } };
  }
}

class UserFacing extends Error {}

module.exports = { Fixer, detectChecks, branchFor, fixPrompt, UserFacing };
