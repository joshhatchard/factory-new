// Shared by the parent and helper. The helper loads this before the old bundle moves.
const fs = require('node:fs/promises');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

async function waitFor(condition, ms) {
  const deadline = Date.now() + ms;
  do {
    if (await condition()) return true;
    await delay(100);
  } while (Date.now() < deadline);
  return false;
}

function exists(file) {
  return fs.lstat(file).then(() => true, (err) => {
    if (err.code === 'ENOENT') return false;
    throw err;
  });
}

async function writeJson(file, data, options) {
  if (options) return fs.writeFile(file, JSON.stringify(data), { mode: 0o600, ...options });
  await fs.writeFile(file + '.tmp', JSON.stringify(data), { mode: 0o600 });
  await fs.rename(file + '.tmp', file);
}

async function swap({ destination, workspace, launch, verify, revision, commit = async () => {}, ackMs = 45000 }) {
  const candidate = path.join(workspace, 'Candidate.app');
  const backup = path.join(workspace, 'Previous.app');
  let moved = false;
  let installed = false;
  let child;
  try {
    await verify(destination, candidate, revision);
    await fs.rename(destination, backup);
    moved = true;
    await fs.rename(candidate, destination);
    installed = true;
    child = await launch(destination, workspace);
    const ack = path.join(workspace, 'ack');
    if (!(await waitFor(() => child.alive() && exists(ack), ackMs)) || !child.alive()) {
      throw new Error('Updated Factory did not acknowledge startup.');
    }
    const result = { revision, message: 'Factory updated. The previous bundle is retained.', backup };
    await fs.writeFile(path.join(workspace, 'commit'), '', { flag: 'wx' });
    await commit(result);
    child.release();
    return result;
  } catch (err) {
    try {
      if (child) await child.stop();
      if (installed) await fs.rename(destination, candidate);
      if (moved) await fs.rename(backup, destination);
    } catch {
      return { revision, blocked: true, recovery: true, backup, message: `Updating Factory failed and the previous app could not be put back automatically. Move ${backup} to ${destination} in Finder, then open it.` };
    }
    return {
      revision,
      blocked: true,
      message: moved ? 'Update failed. The previous Factory bundle was restored.' : 'Update could not replace Factory. Check Applications write access and macOS App Management permission.',
      detail: err.message,
    };
  }
}

module.exports = { exists, swap, waitFor, writeJson };
