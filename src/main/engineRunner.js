// Runs an engine invocation and returns its reply text.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { run } = require('./shell');
const engines = require('./engines');

function tempFile(dir, name, content) {
  fs.mkdirSync(dir, { recursive: true });
  const p = path.join(dir, name);
  if (content != null) fs.writeFileSync(p, content);
  return p;
}

// opts: {engineId, mode, prompt, cwd, screenshot, addDirs, customEngines, issue, repo,
//        onLine, timeoutMs, workDir, runner}
async function runEngine(opts) {
  const workDir = opts.workDir || fs.mkdtempSync(path.join(os.tmpdir(), 'factory-engine-'));
  const stamp = Date.now();
  const promptFile = tempFile(workDir, `prompt-${stamp}.md`, opts.prompt);
  const outputFile = tempFile(workDir, `reply-${stamp}.txt`, null);
  const inv = engines.invocation(
    opts.engineId,
    opts.mode,
    { promptFile, outputFile, screenshot: opts.screenshot, addDirs: opts.addDirs || [], issue: opts.issue, repo: opts.repo, model: opts.model },
    opts.customEngines,
  );
  if (!inv) return { ok: false, code: -1, text: '', error: `Engine "${opts.engineId}" can't ${opts.mode}` };
  opts.onLine?.(`$ ${inv.command}`);
  const exec = opts.runner || run;
  const res = await exec(inv.command, {
    cwd: opts.cwd,
    env: inv.env,
    onLine: opts.onLine,
    timeoutMs: opts.timeoutMs || 30 * 60 * 1000,
  });
  let text = res.stdout || '';
  if (inv.outputFile && fs.existsSync(inv.outputFile)) {
    const fileText = fs.readFileSync(inv.outputFile, 'utf8');
    if (fileText.trim()) text = fileText;
  }
  return { ok: res.code === 0, code: res.code, text, stderr: res.stderr || '', command: inv.command };
}

// Which engines are installed: checks `command -v` in the login shell.
async function installed(customEngines = [], exec = run) {
  const result = {};
  for (const e of engines.list(customEngines)) {
    const bin = e.bin || String(e.command).trim().split(/\s+/)[0];
    const r = await exec(`command -v ${bin.replace(/[^A-Za-z0-9_./-]/g, '')}`, { timeoutMs: 10000 });
    result[e.id] = r.code === 0;
  }
  return result;
}

module.exports = { runEngine, installed };
