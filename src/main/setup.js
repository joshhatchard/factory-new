// First-run checks use the same external CLIs as Factory's regular workflows.
const { homedir } = require('node:os');
const { runFile } = require('./shell');
const { BUILT_IN } = require('./engines');
const { report } = require('./errors');

const HELP = new Map([
  ['gh', 'https://cli.github.com/'],
  ['claude', 'https://code.claude.com/docs/en/setup'],
  ['codex', 'https://developers.openai.com/codex/cli'],
]);

const options = { cwd: homedir(), timeoutMs: 10000, env: { GH_PROMPT_DISABLED: '1' } };
const output = (r) => `${r.stdout}\n${r.stderr}`;

async function toolStatus(exec, bin) {
  const r = await exec(bin, ['--version'], options);
  if (r.code === 0) return 'ready';
  if (/\bENOENT\b|no developer tools were found/i.test(output(r))) return 'missing';
  return 'error';
}

async function gitStatus(exec, platform) {
  if (platform === 'darwin') {
    // Apple's shim can open the Command Line Tools installer when invoked.
    const bin = await exec('/usr/bin/which', ['git'], options);
    if (bin.stdout.trim() === '/usr/bin/git') {
      const tools = await exec('/usr/bin/xcode-select', ['-p'], options);
      if (tools.code !== 0) return /unable to get active developer directory/i.test(output(tools)) ? 'missing' : 'error';
    }
  }
  return toolStatus(exec, 'git');
}

async function engineStatus(exec, id, args, loggedOut) {
  const bin = BUILT_IN[id].bin;
  const installed = await toolStatus(exec, bin);
  if (installed !== 'ready') return installed;
  const r = await exec(bin, args, options);
  if (r.code === 0) return 'ready';
  if (r.code === 1 && loggedOut.test(output(r))) return 'login';
  report(Object.assign(new Error(output(r).trim()), { code: r.code }), { what: `Checking ${bin} sign-in` });
  return 'error';
}

function githubApi(exec, endpoint, ...args) {
  return exec('gh', ['api', '--hostname', 'github.com', endpoint, ...args], options);
}

function githubFailure(r) {
  const message = output(r);
  if (r.code === 4 || /HTTP 401|gh auth login/i.test(message)) return 'login';
  if (/HTTP (403|404)/.test(message) && !/rate limit/i.test(message)) return 'access';
  return 'error';
}

async function githubStatus(exec) {
  const installed = await toolStatus(exec, 'gh');
  if (installed !== 'ready') return { status: installed };
  const r = await githubApi(exec, 'user', '--jq', '.login');
  if (r.code !== 0) {
    report(Object.assign(new Error(output(r).trim()), { code: r.code }), { what: 'Checking GitHub sign-in' });
    return { status: githubFailure(r) };
  }
  const login = r.stdout.trim();
  return /^[a-z\d][a-z\d-]*$/i.test(login) && login !== 'null' ? { status: 'ready', login } : { status: 'error' };
}

async function checkSetup(cfg, exec = runFile, platform = process.platform) {
  if (cfg.apps.length) return null;
  const [git, github, claude, codex] = await Promise.all([
    gitStatus(exec, platform),
    githubStatus(exec),
    engineStatus(exec, 'claude', ['auth', 'status'], /"loggedIn"\s*:\s*false/),
    engineStatus(exec, 'codex', ['login', 'status'], /^Not logged in\s*$/im),
  ]);
  const engines = { claude, codex };
  const engine = [cfg.settings.defaultEngine, 'claude', 'codex'].find((id) => engines[id] === 'ready');
  return { git, github, engines, engine: git === 'ready' && github.status === 'ready' ? engine || null : null };
}

async function projectBranch(repo, exec = runFile) {
  if (!repo || !/^[a-z\d-]+\/[a-z\d_.-]+$/i.test(repo) || /\/\.{1,2}$/.test(repo)) {
    throw new Error('Choose a Git checkout with a github.com origin. Clone the project in Terminal first if you need a local copy.');
  }
  const r = await githubApi(exec, `repos/${repo}`);
  if (r.code !== 0) {
    const status = githubFailure(r);
    if (status === 'login') throw new Error('Sign in to GitHub in Terminal, then check setup again.');
    if (status === 'access') throw new Error(`GitHub CLI cannot access ${repo}. Check the active account, repository access, and any organization SSO requirements.`);
    throw new Error(report(Object.assign(new Error(output(r).trim()), { code: r.code }), { what: `Checking ${repo} on GitHub` }).message);
  }
  let info;
  try { info = JSON.parse(r.stdout); } catch {}
  if (typeof info?.default_branch !== 'string' || !info.default_branch) {
    throw new Error(`Checking ${repo} on GitHub failed: the reply named no default branch. Check \`gh api repos/${repo}\` in Terminal.`);
  }
  if (info.archived) throw new Error(`${repo} is archived. Choose a repository that accepts changes.`);
  if (info.permissions?.push !== true) throw new Error(`The connected GitHub account needs write access to ${repo}.`);
  if (info.has_issues === false) throw new Error(`Enable Issues on ${repo} or choose a repository with Issues enabled.`);
  return info.default_branch;
}

module.exports = { HELP, checkSetup, projectBranch };
