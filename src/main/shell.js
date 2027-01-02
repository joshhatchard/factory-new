// Small helpers for running commands on the Mac.
const { spawn } = require('node:child_process');

// Common install locations, so git, gh, npm and the engine CLIs are found
// even when the factory is opened from Finder rather than a Terminal.
const EXTRA_PATH = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'];

function env(extra = {}) {
  const parts = (process.env.PATH || '').split(':').filter(Boolean);
  for (const p of EXTRA_PATH) if (!parts.includes(p)) parts.push(p);
  return { ...process.env, PATH: parts.join(':'), ...extra };
}

function shellQuote(s) {
  const str = String(s);
  if (/^[A-Za-z0-9_\/.,:=@%+-]+$/.test(str)) return str;
  return `'${str.replace(/'/g, `'\\''`)}'`;
}

function loginShell() {
  return process.env.SHELL || '/bin/zsh';
}

function collect(child, { input, timeoutMs, signal } = {}, processGroup = false) {
  return new Promise((resolve, reject) => {
    const kill = () => {
      try {
        if (processGroup && child.pid) process.kill(-child.pid, 'SIGKILL');
        else child.kill('SIGKILL');
      } catch {}
    };
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', kill);
    };
    let stdout = '';
    let stderr = '';
    let timer;
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', (err) => {
      cleanup();
      if (signal?.aborted) return reject(signal.reason);
      resolve({ code: 127, stdout, stderr: stderr + String(err.message) });
    });
    child.on('close', (code) => {
      cleanup();
      if (signal?.aborted) return reject(signal.reason);
      resolve({ code: code ?? 1, stdout, stderr });
    });
    if (timeoutMs) {
      timer = setTimeout(() => {
        stderr += `\nTimed out after ${Math.round(timeoutMs / 1000)}s`;
        kill();
        if (signal?.aborted) return;
        cleanup();
        // A descendant can hold a pipe open after the shell has exited.
        child.stdout.destroy();
        child.stderr.destroy();
        resolve({ code: 124, stdout, stderr });
      }, timeoutMs);
    }
    signal?.addEventListener('abort', kill, { once: true });
    if (input != null) child.stdin.end(input);
    else child.stdin.end();
  });
}

// Run a program with arguments (no shell). Resolves {code, stdout, stderr}.
function runFile(file, args, opts = {}) {
  opts.signal?.throwIfAborted();
  const processGroup = !!opts.signal && process.platform !== 'win32';
  const child = spawn(file, args, { cwd: opts.cwd, env: env(opts.env), detached: processGroup });
  return collect(child, opts, processGroup);
}

// Run a command line through the user's login shell, so PATH matches Terminal.
function run(cmd, opts = {}) {
  opts.signal?.throwIfAborted();
  const processGroup = !!(opts.timeoutMs || opts.signal) && process.platform !== 'win32';
  const child = spawn(loginShell(), ['-lc', cmd], { cwd: opts.cwd, env: env(opts.env), detached: processGroup });
  if (opts.onLine) lineStream(child, opts.onLine);
  return collect(child, opts, processGroup);
}

function lineStream(child, onLine) {
  for (const stream of [child.stdout, child.stderr]) {
    let buf = '';
    stream.on('data', (d) => {
      buf += d;
      const lines = buf.split(/\r?\n/);
      buf = lines.pop();
      for (const l of lines) onLine(l);
    });
    stream.on('end', () => buf && onLine(buf));
  }
}

// Start a long-running command in its own process group, so stopping it
// also stops everything it started (dev servers, Electron, watchers).
function spawnLong(cmd, { cwd, onLine, extraEnv } = {}) {
  const child = spawn(loginShell(), ['-lc', cmd], {
    cwd,
    env: env(extraEnv),
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (onLine) lineStream(child, onLine);
  return child;
}

// Apps opened from Finder get a bare PATH, so tools installed through
// Homebrew, nvm or the Claude/Codex installers aren't found. Ask the user's
// interactive login shell for its PATH once and use that.
async function loadShellPath(exec = runFile) {
  const marker = '__FACTORY_PATH__';
  const r = await exec(loginShell(), ['-ilc', `printf '${marker}%s${marker}' "$PATH"`], { timeoutMs: 8000 });
  const m = (r.stdout || '').match(new RegExp(`${marker}(.*?)${marker}`));
  if (!m) return false;
  const merged = [...m[1].split(':'), ...(process.env.PATH || '').split(':')].filter(Boolean);
  process.env.PATH = [...new Set(merged)].join(':');
  return true;
}

module.exports = { loadShellPath, env, shellQuote, loginShell, runFile, run, spawnLong, lineStream };
