// Turns any error into: what failed, why, what Factory tried and what to do.
// The visible text stays short; the full detail goes to main.log and to
// "Copy details".
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Identical errors repeat on every poll; log each once per window.
const LOG_EVERY_MS = 10 * 60 * 1000;
const KEEP = 100;
const saved = new Map(); // visible message -> full detail
const logged = new Map(); // visible message -> last time written to the log

const shortPath = (text) => String(text ?? '').split(os.homedir()).join('~');

const redact = (text) => shortPath(text)
  .replace(/\b(gh[pousr]_|github_pat_|sk-)[A-Za-z0-9_-]{8,}/g, '$1[redacted]')
  .replace(/\b(Bearer|token)[ =:]+[A-Za-z0-9._-]{16,}/gi, '$1 [redacted]')
  .replace(/(https?:\/\/)[^/\s:@]+:[^/\s@]+@/g, '$1[redacted]@');

function chain(err) {
  const all = [];
  for (let e = err; e && all.length < 5; e = e.cause) all.push(e);
  return all;
}

const NETWORK = /^(ENOTFOUND|EAI_AGAIN|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENETUNREACH|ENETDOWN|EHOSTUNREACH|EPIPE|UND_ERR\w*)$/;

// Errors from child processes carry their reason only in their output.
const FROM_TEXT = [
  ['ENOSPC', /ENOSPC|No space left on device/i],
  ['rate-limit', /rate limit|HTTP 429/i],
  ['auth', /HTTP 401|Bad credentials|gh auth login|Authentication failed|not logged in to/i],
  ['forbidden', /HTTP 403|Permission to \S+ denied|Resource not accessible/i],
  ['network', /Could not resolve host|error connecting to|Failed to connect to|Connection (reset|refused|timed out)|Network is unreachable|fetch failed|ENOTFOUND|ECONNRESET|ETIMEDOUT|EAI_AGAIN/i],
  ['EPERM', /EPERM|Operation not permitted/i],
  ['EACCES', /EACCES|Permission denied/i],
];

function inspect(err) {
  const errors = chain(err);
  const text = errors.map((e) => [e.message, e.stderr, e.stdout, e.result?.stderr].filter(Boolean).join('\n') || String(e)).join('\n');
  const system = errors.find((e) => typeof e.code === 'string' && /^(E[A-Z0-9_]+|UND_ERR\w*)$/.test(e.code) && !e.code.startsWith('ERR_'));
  const exit = errors.find((e) => Number.isInteger(e.code))?.code;
  let code = system?.code ?? null;
  if (!code && errors.some((e) => e.status === 401)) code = 'auth';
  if (!code) code = FROM_TEXT.find(([, pattern]) => pattern.test(text))?.[0] ?? null;
  if (!code && errors.some((e) => e.name === 'TimeoutError' || e.killed)) code = 'timeout';
  if (code && NETWORK.test(code)) code = 'network';
  return { code, system: system?.code ?? null, exit, syscall: system?.syscall ?? null, path: system?.path ?? null, text };
}

function freeSpace(target) {
  for (let dir = target || os.homedir(); ; dir = path.dirname(dir)) {
    try {
      const { bavail, bsize } = fs.statfsSync(dir);
      return `${(bavail * bsize / 1e9).toFixed(1)} GB free`;
    } catch {
      if (dir === path.dirname(dir)) return 'free space unknown';
    }
  }
}

function permission(file) {
  if (!file) return { folder: 'a folder Factory needs', grant: 'Open System Settings → Privacy & Security → Full Disk Access and enable Factory.' };
  const folder = shortPath(path.dirname(file));
  const privacy = folder.match(/^~\/(Desktop|Documents|Downloads)\b/)?.[1];
  if (privacy) return { folder, grant: `Open System Settings → Privacy & Security → Files & Folders → Factory and turn on ${privacy} Folder.` };
  if (/^\/Applications\b/.test(file)) {
    return { folder, grant: 'Open System Settings → Privacy & Security → App Management and enable Factory, and check your account can write to /Applications.' };
  }
  return { folder, grant: `Open System Settings → Privacy & Security → Full Disk Access and enable Factory, or check the owner of ${folder} in Finder → Get Info.` };
}

const firstLine = (text) => redact(text).split('\n').map((line) => line.trim()).find(Boolean)?.slice(0, 240) || 'No reason was reported.';
const sentence = (text) => (/[.!?:]$/.test(text) ? text : `${text}.`);

// `owned` says the missing file is one Factory makes itself.
// Urgent means access, or that Factory cannot run. Everything else is routine.
function explain(err, info, { owned = false, retries = false } = {}) {
  const file = info.path ? shortPath(info.path) : null;
  const again = retries ? 'Factory retries automatically.' : 'Try again.';
  if (err?.explain) return { severity: 'routine', ...err.explain };
  switch (info.code) {
    case 'EPERM':
    case 'EACCES': {
      const { folder, grant } = permission(info.path);
      return { cause: `macOS blocked access to ${folder}.`, action: grant, severity: 'urgent' };
    }
    case 'ENOENT':
      if (info.syscall?.startsWith('spawn')) {
        return { cause: `the program ${file || info.syscall.slice(6)} was not found.`, action: 'Install it, or check it is on your PATH, then try again.', severity: 'urgent' };
      }
      return { cause: `${file || 'a file'} is missing.`,
        action: owned ? 'Factory recreates it on the next attempt.' : 'Restore that file, then try again.', severity: 'routine' };
    case 'ENOSPC':
      return { cause: `the disk is full (${freeSpace(info.path)}).`, action: 'Free up disk space, then try again.', severity: 'urgent' };
    case 'EBUSY':
    case 'ENOTEMPTY':
      return { cause: `another process is using ${file || 'a file Factory needs'}.`, action: 'Factory retries automatically.', severity: 'routine' };
    case 'network':
      return { cause: 'the network or GitHub could not be reached.', action: `${again} Check your connection if it keeps happening.`, severity: 'routine' };
    case 'timeout':
      return { cause: 'it took too long and was stopped.', action: again, severity: 'routine' };
    case 'rate-limit':
      return { cause: 'GitHub’s rate limit was reached.', action: retries ? 'Factory retries after the limit resets, within an hour.' : 'The limit resets within an hour, so wait and try again.', severity: 'routine' };
    case 'auth':
      return { cause: 'GitHub rejected the saved sign-in.', action: 'Run `gh auth login -h github.com` in Terminal.', severity: 'urgent' };
    case 'forbidden':
      return { cause: 'GitHub refused access.', action: 'Check the signed-in account has write access to the repository (`gh auth status`).', severity: 'urgent' };
    default:
      return { cause: sentence(firstLine(err?.message ?? err)), action: retries ? 'Factory retries automatically.' : '', severity: 'routine' };
  }
}

function detail(message, err, { what, step, severity, info }) {
  const lines = [
    message,
    `Time: ${new Date().toISOString()}`,
    `Operation: ${what}`,
    step && `Step: ${step}`,
    `Code: ${info.system || info.code || (info.exit === undefined ? 'none' : `exit ${info.exit}`)}`,
    info.syscall && `Syscall: ${info.syscall}`,
    info.path && `Path: ${info.path}`,
    `Severity: ${severity}`,
    ...chain(err).map((e, i) => [
      `${i ? 'Caused by' : 'Error'}: ${e.stack || e.message || e}`,
      e.stderr && `stderr: ${String(e.stderr).slice(-4000)}`,
      e.stdout && `stdout: ${String(e.stdout).slice(-2000)}`,
    ].filter(Boolean).join('\n')),
    ...(err?.also || []).map((other) => `Also: ${other.stack || other.message || other}`),
  ];
  return redact(lines.filter(Boolean).join('\n'));
}

function remember(message, full, now = Date.now()) {
  saved.delete(message);
  saved.set(message, full);
  if (saved.size > KEEP) saved.delete(saved.keys().next().value);
  if (now - (logged.get(message) ?? -Infinity) < LOG_EVERY_MS) return;
  logged.delete(message);
  logged.set(message, now);
  if (logged.size > KEEP) logged.delete(logged.keys().next().value);
  console.error(full);
}

// Builds, logs and keeps the structured form of an error.
function report(err, { what, step = null, tried = '', owned, retries, action: override } = {}) {
  const info = inspect(err);
  const explained = explain(err, info, { owned, retries });
  const { cause, severity } = explained;
  const action = override ?? explained.action;
  const shown = info.system || (/^E[A-Z]+$/.test(info.code || '') ? info.code : info.exit === undefined ? null : `exit ${info.exit}`);
  const message = redact([`${what} failed${shown ? ` (${shown})` : ''}: ${cause}`, tried && sentence(tried), action].filter(Boolean).join(' '));
  remember(message, detail(message, err, { what, step, severity, info }));
  return { message, cause, action, severity, step, code: info.system || info.code, syscall: info.syscall, path: info.path && shortPath(info.path) };
}

// For an error whose wording is already written: keeps and logs the detail.
function note(message, err = new Error(message), { what = 'Factory', step = null } = {}) {
  if (saved.has(message)) return message; // already kept with the original error
  const info = inspect(err);
  // A line built from earlier reports carries their detail, not just its own.
  const inside = [...saved].filter(([key]) => key !== message && message.includes(key)).map(([, full]) => full);
  remember(message, inside.length ? redact([message, ...inside].join('\n\n')) : detail(message, err, { what, step, severity: explain(err, info).severity, info }));
  return message;
}

function detailsFor(message) {
  // A window may show the sentence with words around it, or only part of it.
  const match = saved.get(message) || [...saved].reverse().find(([key]) => message.includes(key) || (message.length > 30 && key.includes(message)))?.[1];
  return redact(`${match || message}\nShown: ${message}\nTime copied: ${new Date().toISOString()}`);
}

// An error about to reach a window. Factory's own sentences stay as written;
// raw system, git and GitHub errors are explained first.
function surface(err, what) {
  if (!(err instanceof Error)) return err;
  const info = inspect(err);
  const raw = info.system || /^(git |GitHub [A-Z]+ )/.test(err.message);
  if (raw) {
    const original = new Error(err.message, { cause: err.cause });
    Object.assign(original, err, { stack: err.stack });
    err.message = report(original, { what }).message;
  } else note(err.message, err, { what });
  return err;
}

module.exports = { report, note, surface, detailsFor, inspect, shortPath, redact };
