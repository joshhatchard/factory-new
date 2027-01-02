// Git helpers. Every function takes an `exec(args, opts)` that runs git and
// resolves {code, stdout, stderr}, so tests can fake it.
const { runFile } = require('./shell');

const gitExec = (args, opts = {}) => runFile('git', args, opts);

async function out(exec, args, cwd) {
  const r = await exec(args, { cwd });
  if (r.code !== 0) {
    const err = new Error(`git ${args.join(' ')} failed: ${(r.stderr || r.stdout).trim()}`);
    err.result = r;
    throw err;
  }
  return r.stdout.trim();
}

// "git@github.com:me/app.git" or "https://github.com/me/app" -> "me/app"
function parseRepoSlug(url) {
  if (!url) return null;
  const m = String(url).trim().match(/github\.com[:/]+([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/);
  return m ? `${m[1]}/${m[2]}` : null;
}

async function repoSlug(dir, exec = gitExec) {
  try {
    return parseRepoSlug(await out(exec, ['remote', 'get-url', 'origin'], dir));
  } catch {
    return null;
  }
}

const INSTALL_FILES = ['package.json', 'package-lock.json', 'npm-shrinkwrap.json'];

function needsInstall(changedFiles) {
  return changedFiles.some((f) => INSTALL_FILES.includes(f));
}

// Bring `dir` up to date with origin/<branch> if it is safe to do so.
// Returns {status, reason?, from?, to?, changed?, needsInstall?}
//   status: 'up-to-date' | 'updated' | 'skipped' | 'error'
async function checkForUpdate(dir, branch = 'main', exec = gitExec) {
  try {
    await out(exec, ['fetch', '--quiet', 'origin', branch], dir);
    const current = await out(exec, ['rev-parse', '--abbrev-ref', 'HEAD'], dir);
    if (current !== branch) {
      return { status: 'skipped', reason: `Folder is on branch "${current}", not "${branch}"` };
    }
    const dirty = await out(exec, ['status', '--porcelain', '--untracked-files=no'], dir);
    if (dirty) return { status: 'skipped', reason: 'Folder has uncommitted changes' };
    const from = await out(exec, ['rev-parse', 'HEAD'], dir);
    const to = await out(exec, ['rev-parse', `origin/${branch}`], dir);
    if (from === to) return { status: 'up-to-date', from, to };
    const ancestor = await exec(['merge-base', '--is-ancestor', from, to], { cwd: dir });
    if (ancestor.code !== 0) {
      return { status: 'skipped', reason: `Local ${branch} has commits that are not on GitHub` };
    }
    const changed = (await out(exec, ['diff', '--name-only', from, to], dir)).split('\n').filter(Boolean);
    await out(exec, ['merge', '--ff-only', '--quiet', `origin/${branch}`], dir);
    return { status: 'updated', from, to, changed, needsInstall: needsInstall(changed) };
  } catch (err) {
    return { status: 'error', reason: err.message, error: err };
  }
}

module.exports = { gitExec, out, parseRepoSlug, repoSlug, needsInstall, checkForUpdate };
