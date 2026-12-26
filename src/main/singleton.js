// Chromium's single-instance lock lives in the data folder as SingletonLock
// (a symlink to "host-pid"), SingletonSocket and SingletonCookie. If Factory
// was killed, or an older copy used the same folder, those can be left behind
// and stop Factory from starting. This clears them when no other Factory is
// actually running.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const FILES = ['SingletonLock', 'SingletonSocket', 'SingletonCookie'];

function lockPid(dir) {
  try {
    const target = fs.readlinkSync(path.join(dir, 'SingletonLock'));
    const m = target.match(/-(\d+)$/);
    return m ? Number(m[1]) : null;
  } catch {
    return null;
  }
}

function alive(pid) {
  if (!pid || pid === process.pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

// Other running Factory main processes (not helper processes), by command line.
function otherFactories(execName = process.execPath) {
  try {
    const out = execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' });
    return out
      .split('\n')
      .map((l) => l.trim().match(/^(\d+)\s+(.*)$/))
      .filter((m) => m && m[2].startsWith(execName) && !m[2].includes('--type='))
      .map((m) => Number(m[1]))
      .filter((p) => p !== process.pid);
  } catch {
    return [];
  }
}

// Returns a short description of what it did, for the log.
function clearStaleLock(dir, { others = otherFactories } = {}) {
  const exists = FILES.some((f) => {
    try { fs.lstatSync(path.join(dir, f)); return true; } catch { return false; }
  });
  if (!exists) return 'no lock';
  const pid = lockPid(dir);
  if (alive(pid)) return `lock held by running process ${pid}`;
  const running = others();
  if (running.length) return `another Factory is running (${running.join(', ')})`;
  for (const f of FILES) {
    try { fs.rmSync(path.join(dir, f), { force: true }); } catch {}
  }
  return `cleared stale lock${pid ? ` from process ${pid}` : ''}`;
}

module.exports = { clearStaleLock, lockPid, alive, otherFactories, FILES };
