// The fix loop: picks up approved tickets, has an engine fix them in a
// separate working clone, runs checks, opens a PR, and (if Auto-merge is on)
// merges it once checks pass.
const { EventEmitter } = require('node:events');
const { AsyncLocalStorage } = require('node:async_hooks');
const crypto = require('node:crypto');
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

// The npm checks a repo's GitHub Actions run, so fixes are tested locally the
// same way before a PR is opened. Single-line `run:` steps only.
const CI_CHECK = /^(npm test|npm run [\w:.-]+|npx playwright test( [\w./:-]+)*)$/;
const NOT_CHECKS = /^npm run (dev|start|local|preview|release|publish|deploy|dist|package)\b/;
// Slow checks left to GitHub unless "Full local checks" is on; Factory fixes
// GitHub failures itself once, so this trades a little risk for a lot of speed.
const SLOW_CHECK = /playwright|e2e|\bbuild\b|build:/;

function checksFromWorkflows(dir) {
  const wfDir = path.join(dir, '.github', 'workflows');
  let files = [];
  try { files = fs.readdirSync(wfDir).filter((f) => /\.ya?ml$/.test(f)); } catch { return []; }
  const cmds = [];
  for (const f of files) {
    // Group run steps by job, and skip jobs marked continue-on-error (they can't fail CI).
    const jobs = [];
    let job = null;
    let inJobs = false;
    for (const line of fs.readFileSync(path.join(wfDir, f), 'utf8').split('\n')) {
      if (/^jobs:\s*$/.test(line)) { inJobs = true; continue; }
      if (/^\S/.test(line)) inJobs = false;
      if (!inJobs) continue;
      const jobName = line.match(/^  ([\w-]+):\s*$/);
      if (jobName) { job = { optional: false, cmds: [] }; jobs.push(job); continue; }
      if (!job) continue;
      if (/^    continue-on-error:\s*true\b/.test(line)) job.optional = true;
      const run = line.match(/^\s*(?:-\s*)?run:\s*(.+?)\s*$/);
      if (run) job.cmds.push(run[1].replace(/^['"]|['"]$/g, '').trim());
    }
    for (const j of jobs) {
      if (j.optional) continue;
      for (const cmd of j.cmds) if (CI_CHECK.test(cmd) && !NOT_CHECKS.test(cmd) && !cmds.includes(cmd)) cmds.push(cmd);
    }
  }
  return cmds;
}

// Playwright needs its browser downloaded once before e2e tests can run.
function needsPlaywright(checks, pkg) {
  const scripts = (pkg && pkg.scripts) || {};
  return checks.some((c) => /playwright/.test(c) || /playwright/.test(scripts[(c.match(/^npm run ([\w:.-]+)/) || [])[1]] || ''));
}

function branchFor(number) {
  return `factory/issue-${number}`;
}

function tail(text, lines = 60) {
  return String(text || '').trim().split('\n').slice(-lines).join('\n');
}

function fixPrompt({ issue, screenshot, checks, brief }) {
  return [
    `Fix GitHub issue #${issue.number} in this repository.`,
    '',
    brief ? `Project brief (a map of this codebase written earlier; trust the code if they disagree):\n\n${brief}\n` : '',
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
    '- Finish your reply with exactly this block, for the pull request:',
    'PR_TITLE: <imperative title for the change, 4 to 9 words, at most 60 characters, no issue number>',
    'SUMMARY:',
    '- <one bullet per notable change, plain English>',
  ].filter((l) => l !== null).join('\n');
}

// Read the PR_TITLE / SUMMARY block an engine was asked to end with.
function parseFixSummary(text) {
  const t = String(text || '');
  const title = (t.match(/PR_TITLE:\s*(.+)/) || [])[1];
  const sumIdx = t.lastIndexOf('SUMMARY:');
  const bullets = sumIdx >= 0
    ? t.slice(sumIdx + 8).split('\n').map((l) => l.trim()).filter((l) => /^[-*•]\s+/.test(l)).map((l) => `- ${l.replace(/^[-*•]\s+/, '')}`)
    : [];
  return {
    title: title ? title.trim().replace(/^["'`]+|["'`.]+$/g, '').slice(0, 72) : null,
    bullets: bullets.slice(0, 12),
  };
}

class Fixer extends EventEmitter {
  constructor({
    getConfig, gh, dataDir, tickets,
    exec = (args, opts) => runFile('git', args, opts),
    shell = run,
    ghCli = (args, opts) => runFile('gh', args, opts),
    runEngineFn = runEngine,
    installed = null,
    briefs = null,
  }) {
    super();
    Object.assign(this, { getConfig, gh, dataDir, tickets, exec, shell, ghCli, runEngineFn, briefs });
    this.installed = installed; // async () => {engineId: bool}
    this.jobs = new Map(); // `${repo}#${n}` -> {appId, number, title, engine, step, slot}
    this.inflight = new Set(); // promises of running jobs
    this.als = new AsyncLocalStorage();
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

  // The first running job (kept for the menu and older callers).
  get current() {
    return this.jobs.values().next().value || null;
  }

  step(s) {
    const job = this.als.getStore();
    if (job) job.step = s;
    this.note(job ? `· #${job.number}: ${s}` : `· ${s}`);
    this.emit('change');
  }

  parallel() {
    const n = Number(this.getConfig().settings.parallelTickets);
    return Number.isFinite(n) ? Math.min(4, Math.max(1, Math.round(n))) : 2;
  }

  // Each job gets its own copy of the repo, so tickets can run side by side.
  workspace(app, slot = 0) {
    return path.join(this.dataDir, 'workspaces', `${app.repo.replace('/', '__')}${slot ? `__${slot}` : ''}`);
  }

  freeSlot(app) {
    const used = new Set([...this.jobs.values()].filter((j) => j.appId === app.id).map((j) => j.slot));
    let slot = 0;
    while (used.has(slot)) slot++;
    return slot;
  }

  // Start a job without waiting for it; drain() waits for all of them.
  launch(app, issue, opts = {}) {
    const p = this.work(app, issue, opts).finally(() => this.inflight.delete(p));
    this.inflight.add(p);
    return p;
  }

  async drain() {
    while (this.inflight.size) await Promise.all([...this.inflight]);
  }

  async git(args, cwd) {
    const r = await this.exec(args, { cwd, timeoutMs: 10 * 60 * 1000 });
    if (r.code !== 0) throw new Error(`git ${args.join(' ')}: ${(r.stderr || r.stdout).trim().slice(0, 300)}`);
    return r.stdout.trim();
  }

  async prepareWorkspace(app, branch, { fromBranch = null, slot = 0 } = {}) {
    const dir = this.workspace(app, slot);
    if (!fs.existsSync(path.join(dir, '.git'))) {
      fs.mkdirSync(path.dirname(dir), { recursive: true });
      const r = await this.ghCli(['repo', 'clone', app.repo, dir], { timeoutMs: 15 * 60 * 1000 });
      if (r.code !== 0) throw new Error(`Could not clone ${app.repo}: ${(r.stderr || r.stdout).trim()}`);
    }
    const base = app.branch || 'main';
    const start = fromBranch ? `origin/${fromBranch}` : `origin/${base}`;
    // Throw away anything a previous, interrupted run left behind.
    await this.git(['reset', '--quiet', '--hard'], dir);
    await this.git(['clean', '-fdq', '-e', 'node_modules'], dir);
    await this.git(['fetch', '--quiet', 'origin', fromBranch || base], dir);
    await this.git(['checkout', '--quiet', '-f', '-B', branch, start], dir);
    await this.git(['reset', '--quiet', '--hard', start], dir);
    await this.git(['clean', '-fdq', '-e', 'node_modules'], dir);
    return dir;
  }

  readPkg(dir) {
    try { return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')); } catch { return null; }
  }

  // Same checks as the repo's CI when it has any, else test/lint/typecheck.
  checksFor(app, dir) {
    if (app.checkCommand) return [app.checkCommand];
    const fromCi = checksFromWorkflows(dir);
    const all = fromCi.length ? fromCi : detectChecks(this.readPkg(dir));
    if (this.getConfig().settings.fullLocalChecks) return all;
    const pkg = this.readPkg(dir);
    const scripts = (pkg && pkg.scripts) || {};
    return all.filter((c) => {
      const script = scripts[(c.match(/^npm run ([\w:.-]+)/) || [])[1]] || '';
      return !SLOW_CHECK.test(c) && !/playwright/.test(script);
    });
  }

  // Runs the formatter and browser setup the checks depend on.
  async prepareChecks(checks, dir) {
    const pkg = this.readPkg(dir);
    const scripts = (pkg && pkg.scripts) || {};
    if (scripts.format && checks.some((c) => /format/.test(c))) {
      this.note('$ npm run format');
      await this.shell('npm run format', { cwd: dir, timeoutMs: 5 * 60 * 1000 });
    }
    if (needsPlaywright(checks, pkg)) {
      this.note('$ npx playwright install chromium');
      await this.shell('npx playwright install chromium', { cwd: dir, timeoutMs: 15 * 60 * 1000 });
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

  // The oldest approved tickets across all apps that aren't already running.
  async nextTickets(limit = 1) {
    const found = [];
    for (const app of this.getConfig().apps) {
      if (!app.repo) continue;
      let items;
      try {
        items = await this.gh.listIssues(app.repo, labels.STATES.approved);
      } catch (err) {
        this.lastError = err.message;
        continue;
      }
      for (const issue of items) if (!this.jobs.has(`${app.repo}#${issue.number}`)) found.push({ app, issue });
    }
    found.sort((a, b) => a.issue.number - b.issue.number);
    return found.slice(0, limit);
  }

  async nextTicket() {
    return (await this.nextTickets(1))[0] || null;
  }

  // opts.ciFailure: text of failed GitHub checks on this ticket's open PR;
  // the engine then fixes that on the existing branch.
  async work(app, issue, opts = {}) {
    const ciFailure = opts.ciFailure || null;
    const settings = this.getConfig().settings;
    const engineId = this.engineFor(app, issue);
    const engine = engines.find(engineId, settings.customEngines);
    const key = `${app.repo}#${issue.number}`;
    if (this.jobs.has(key)) return null;
    const job = { appId: app.id, number: issue.number, title: issue.title, engine: engine?.name || engineId, step: 'Starting', slot: this.freeSlot(app) };
    this.jobs.set(key, job);
    this.emit('change');
    return this.als.run(job, () => this.workInner(app, issue, opts, { ciFailure, settings, engineId, engine, job, key }));
  }

  async workInner(app, issue, opts, { ciFailure, settings, engineId, engine, job, key }) {
    const branch = branchFor(issue.number);
    this.remember(app.repo, issue.number, { claimed: true, branch });

    try {
      if (!engine) throw new UserFacing(`Engine "${engineId}" is not set up in Factory.\n\nWhat you can do: pick another engine for this ticket in Factory, then click **Try again**.`);
      if (this.installed) {
        const have = await this.installed();
        if (!have[engineId]) throw new UserFacing(`${engine.name} isn't installed on this Mac (or Factory can't find it), so nothing was changed.\n\nWhat you can do: install it, or pick another engine in Factory's Settings, then click **Try again**.`);
      }
      await this.setState(
        app,
        issue.number,
        'working',
        ciFailure
          ? `Factory: GitHub checks failed on the PR, so ${engine.name} is fixing them on \`${branch}\`.`
          : `Factory: ${engine.name} is working on this on branch \`${branch}\`.`,
      );

      this.step('Preparing a clean copy of the repo');
      const dir = await this.prepareWorkspace(app, branch, { fromBranch: ciFailure ? branch : null, slot: job.slot });
      await this.installIfNeeded(dir);

      const checks = this.checksFor(app, dir);
      const brief = this.briefs ? await this.briefs.generate(app, { engineId, customEngines: settings.customEngines, cwd: dir }).catch(() => null) : null;
      const size = labels.sizeOf(issue.labels);
      // Small tickets go to a faster Claude model; other engines keep their default.
      const model = size === 'small' && engineId === 'claude' ? settings.fastModel || null : null;
      if (model) this.note(`Small ticket: using the faster model "${model}"`);
      const shot = this.tickets?.localScreenshot(issue) || null;
      const shotRef = shot ? engines.screenshotRef(engineId, shot) : null;
      const engineOpts = {
        engineId, mode: 'fix', cwd: dir, screenshot: shot, addDirs: shot ? [path.dirname(shot)] : [],
        customEngines: settings.customEngines, issue: issue.number, repo: app.repo,
        workDir: path.join(this.dataDir, 'runs'), onLine: (l) => this.note(l), model,
      };

      const basePrompt = ciFailure
        ? `${fixPrompt({ issue, screenshot: shotRef, checks, brief })}\n\nYour earlier change for this issue is already on this branch, but GitHub's checks failed on the pull request:\n\n${ciFailure}\n\nFix what makes these checks fail. Keep the change for the issue.`
        : fixPrompt({ issue, screenshot: shotRef, checks, brief });
      this.step(ciFailure ? `${engine.name} is fixing the failed GitHub checks` : `${engine.name} is fixing it`);
      let res = await this.runEngineFn({ ...engineOpts, prompt: basePrompt });
      if (!res.ok) throw new UserFacing(`${engine.name} stopped with an error:\n\n\`\`\`\n${tail(res.stderr || res.text || res.error, 30)}\n\`\`\``);
      let summary = res.text;

      const changed = await this.git(['status', '--porcelain'], dir);
      if (!changed) throw new UserFacing(`${engine.name} finished without changing any files.\n\n${tail(summary, 25)}\n\nWhat you can do: edit the ticket to say more exactly what should change, then click **Try again**.`);

      let checkResult = { ok: true };
      if (checks.length) {
        this.step('Running the same checks as GitHub');
        await this.prepareChecks(checks, dir);
        checkResult = await this.runChecks(checks, dir);
        if (!checkResult.ok) {
          this.step(`Checks failed, asking ${engine.name} to fix them`);
          res = await this.runEngineFn({
            ...engineOpts,
            prompt: `${basePrompt}\n\nYour attempt is in the working tree, but \`${checkResult.command}\` failed:\n\n${checkResult.output}\n\nFix the failure.`,
          });
          if (res.ok) summary = res.text;
          this.step('Running checks again');
          await this.prepareChecks(checks, dir);
          checkResult = await this.runChecks(checks, dir);
        }
      }

      this.step('Committing and pushing');
      await this.git(['add', '-A'], dir);
      const subject = ciFailure ? `Fix failing checks for #${issue.number}` : `Fix #${issue.number}: ${issue.title}`;
      await this.git(['commit', '--quiet', '-m', `${subject}\n\nMade by ${engine.name} via Factory.`], dir);
      await this.git(['push', '--quiet', '--force', '-u', 'origin', branch], dir);

      if (!checkResult.ok) {
        throw new UserFacing(
          `The change is on branch \`${branch}\`, but \`${checkResult.command}\` still fails after one retry, so no PR was opened:\n\n\`\`\`\n${tail(checkResult.output, 30)}\n\`\`\`\n\nWhat you can do: click **Try again** in Factory, or edit the ticket to give the engine more detail first.`,
        );
      }

      if (ciFailure) {
        await this.setState(app, issue.number, 'prOpen', `Factory pushed a fix for the failed checks to PR #${opts.prNumber}. GitHub is running the checks again.`);
        this.note(`Pushed a fix for the failed checks on PR #${opts.prNumber}`);
        return { number: opts.prNumber };
      }

      this.step('Opening a pull request');
      const pr = await this.openPull(app, issue, branch, { engine: engine.name, summary, checks });
      this.remember(app.repo, issue.number, { pr: pr.number, claimed: false });
      await this.setState(app, issue.number, 'prOpen', `Factory opened ${pr.html_url}`);
      this.note(`PR #${pr.number} opened for #${issue.number}`);
      this.emit('pr', { app, issue, pr });
      return pr;
    } catch (err) {
      const msg = err instanceof UserFacing
        ? err.message
        : `Factory hit an error: ${err.message}\n\nWhat you can do: click **Try again** in Factory. If it keeps happening, send this message to Claude.`;
      this.lastError = msg;
      this.note(msg);
      this.remember(app.repo, issue.number, { claimed: false });
      try { await this.setState(app, issue.number, 'needsHelp', msg); } catch {}
      return null;
    } finally {
      this.jobs.delete(key);
      this.emit('change');
      this.tickets?.refresh(app.id);
    }
  }

  // npm install only when package.json or the lockfile changed since last time.
  async installIfNeeded(dir) {
    if (!fs.existsSync(path.join(dir, 'package.json'))) return false;
    const hash = crypto.createHash('sha1');
    for (const f of ['package.json', 'package-lock.json', 'npm-shrinkwrap.json']) {
      const p = path.join(dir, f);
      if (fs.existsSync(p)) hash.update(fs.readFileSync(p));
    }
    const digest = hash.digest('hex');
    const stamp = path.join(dir, '.git', 'factory-install-hash');
    const have = fs.existsSync(stamp) ? fs.readFileSync(stamp, 'utf8').trim() : '';
    if (have === digest && fs.existsSync(path.join(dir, 'node_modules'))) {
      this.note('Dependencies unchanged, skipping npm install');
      return false;
    }
    this.step('Installing dependencies');
    const r = await this.shell('npm install --no-audit --no-fund', { cwd: dir, timeoutMs: 20 * 60 * 1000 });
    if (r.code !== 0) throw new UserFacing(`npm install failed in the factory's copy:\n\n\`\`\`\n${tail(r.stderr || r.stdout, 30)}\n\`\`\``);
    fs.writeFileSync(stamp, digest);
    return true;
  }

  async openPull(app, issue, branch, { engine, summary, checks }) {
    const owner = app.repo.split('/')[0];
    const existing = await this.gh.api(`repos/${app.repo}/pulls?state=open&head=${owner}:${encodeURIComponent(branch)}`);
    if (existing && existing.length) return existing[0];
    const parsed = parseFixSummary(summary);
    const body = [
      '## Summary',
      '',
      parsed.bullets.length ? parsed.bullets.join('\n') : tail(summary, 15) || 'See the linked issue.',
      '',
      `Fixes #${issue.number}`,
      '',
      '## Checks',
      '',
      checks.length ? checks.map((c) => `- \`${c}\` passed locally`).join('\n') : '- No local checks found in package.json',
      '',
      `<sub>Made by ${engine} via Factory.</sub>`,
    ].join('\n');
    const title = parsed.title || issue.title;
    return this.gh.createPull(app.repo, { title, body, head: branch, base: app.branch || 'main' });
  }

  // For tickets with an open PR: merge when Auto-merge is on and checks pass.
  async mergeTick() {
    const { apps } = this.getConfig();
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

  // Looks after one open factory PR: fixes failed GitHub checks once, flags
  // conflicts, and merges when Auto-merge is on and everything passes.
  async tryMerge(app, issue, prNumber) {
    const { settings } = this.getConfig();
    const key = `${app.repo}#${issue.number}`;
    const mem = this.memory[key] || {};
    const pr = await this.gh.getPull(app.repo, prNumber);
    if (pr.merged) return 'merged';
    if (pr.state !== 'open') return 'closed';
    const sha = pr.head.sha;

    const checks = await this.gh.checksState(app.repo, sha);
    if (checks === 'pending') return 'waiting';
    if (checks === 'failure') {
      if (mem.handledSha === sha) return 'failed';
      const retries = mem.ciRetries || 0;
      if (retries < 1 && !settings.fixerPaused && this.jobs.size < this.parallel() && !this.jobs.has(key)) {
        const failure = await this.describeFailures(app, sha);
        this.remember(app.repo, issue.number, { ciRetries: retries + 1, handledSha: sha });
        this.note(`GitHub checks failed on PR #${prNumber}; asking the engine to fix them`);
        this.launch(app, issue, { ciFailure: failure, prNumber });
        return 'retrying';
      }
      if (retries < 1) return 'waiting'; // engine busy or paused; try on a later round
      this.remember(app.repo, issue.number, { handledSha: sha });
      const failure = await this.describeFailures(app, sha);
      await this.setState(
        app,
        issue.number,
        'needsHelp',
        `GitHub checks still fail on PR #${prNumber} after Factory tried to fix them once, so it stopped here.\n\n${failure}\n\nWhat you can do: click **Try again** in Factory to start this ticket over, or edit the ticket to give the engine more detail first.`,
      );
      return 'failed';
    }

    if (pr.mergeable === null) return 'waiting'; // GitHub is still working it out
    if (pr.mergeable === false) {
      if (mem.handledSha === sha) return 'conflict';
      // Usually another factory fix merged first. Redo this one on the new main, once.
      if ((mem.conflictRetries || 0) < 1) {
        this.remember(app.repo, issue.number, { handledSha: sha, conflictRetries: (mem.conflictRetries || 0) + 1, ciRetries: 0 });
        await this.setState(app, issue.number, 'approved', `PR #${prNumber} clashes with newer changes on main, so Factory is redoing the fix on top of them.`);
        return 'redo';
      }
      this.remember(app.repo, issue.number, { handledSha: sha });
      await this.setState(
        app,
        issue.number,
        'needsHelp',
        `PR #${prNumber} clashes with newer changes on main, so it can't merge.\n\nWhat you can do: click **Try again** in Factory. The engine will redo the fix on top of the latest main.`,
      );
      return 'conflict';
    }
    if (!settings.autoMerge) return 'ready';
    await this.gh.mergePull(app.repo, prNumber);
    this.note(`Merged PR #${prNumber} (fixes #${issue.number})`);
    this.emit('merged', { app, issue, prNumber });
    return 'merged';
  }

  // Short text about which GitHub checks failed and why, for the engine and the ticket.
  async describeFailures(app, sha) {
    try {
      const failed = await this.gh.failedChecks(app.repo, sha);
      if (!failed.length) return 'GitHub reported failed checks.';
      return failed
        .map((f) => `Check **${f.name}** failed.${f.log ? `\n\n\`\`\`\n${f.log}\n\`\`\`` : f.summary ? `\n\n${f.summary}` : ''}`)
        .join('\n\n');
    } catch (err) {
      return `GitHub reported failed checks (details unavailable: ${err.message}).`;
    }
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

  // Starts new jobs up to the parallel limit, then waits for what it started.
  async tick() {
    if (this.choosing) return;
    this.choosing = true;
    const started = [];
    try {
      await this.mergeTick();
      if (!this.getConfig().settings.fixerPaused) {
        const free = this.parallel() - this.jobs.size;
        if (free > 0) for (const { app, issue } of await this.nextTickets(free)) started.push(this.launch(app, issue));
      }
    } finally {
      this.choosing = false;
    }
    await this.drain();
  }

  start(intervalMs = 30000) {
    this.stop();
    const loop = () => {
      this.tick().catch((err) => this.note(`Fix loop error: ${err.message}`));
      this.timer = setTimeout(loop, intervalMs);
    };
    this.releaseStaleClaims().finally(() => (this.timer = setTimeout(loop, 3000)));
  }

  stop() {
    clearTimeout(this.timer);
    this.timer = null;
  }

  state() {
    return { fixer: { current: this.current, jobs: [...this.jobs.values()], lastError: this.lastError, log: this.log.slice(-200) } };
  }
}

class UserFacing extends Error {}

module.exports = { checksFromWorkflows, needsPlaywright, parseFixSummary, Fixer, detectChecks, branchFor, fixPrompt, UserFacing };
