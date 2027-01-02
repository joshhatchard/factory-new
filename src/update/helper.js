// Detached from the old app. Uses fixed paths and inherits no build or GitHub
// environment. The current signed bundle supplies this helper.
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { DESTINATION, EXECUTABLE, SYSTEM_ENV, SHA, installedRevision, verifyPair, verifyReleasePair } = require('./mac');
const rawFs = require('./rawFs').promises;
const { exists, swap, waitFor, writeJson } = require('./transaction');
const { mode, VERSION } = require('../product');

function isAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (err) { return err.code !== 'ESRCH'; }
}

async function launch(bundle, workspace) {
  const child = spawn(path.join(bundle, EXECUTABLE), [], {
    env: { ...SYSTEM_ENV, ...(workspace && { FACTORY_UPDATE_TRIAL: workspace }) },
    stdio: 'ignore',
    detached: true,
  });
  child.on('error', () => {});
  await once(child, 'spawn');
  const alive = () => child.exitCode === null && child.signalCode === null;
  return {
    alive,
    release: () => child.unref(),
    stop: async () => {
      if (alive()) child.kill('SIGKILL');
      if (!(await waitFor(() => !alive(), 5000))) throw new Error('Updated Factory did not exit.');
    },
  };
}

async function runHelper([workspace, oldPid, revision], dataDir) {
  const marker = path.join(dataDir, 'factory-update-pending.json');
  const validRevision = mode === 'release' ? VERSION.test(revision) : SHA.test(revision);
  if (!mode || !/^\/Applications\/\.factory-update-[\w]+$/.test(workspace) || !validRevision || !/^[1-9]\d*$/.test(oldPid)
      || process.ppid !== Number(oldPid) || process.execPath !== path.join(DESTINATION, EXECUTABLE)) throw new Error('Invalid handoff.');
  const pending = JSON.parse(await fs.readFile(marker, 'utf8'));
  if ((pending.mode ?? 'local') !== mode || pending.workspace !== workspace
      || pending.revision !== revision || pending.pid !== Number(oldPid)) throw new Error('Invalid handoff marker.');
  const dir = await fs.lstat(workspace);
  if (!dir.isDirectory() || dir.uid !== process.getuid() || (dir.mode & 0o077) !== 0) throw new Error('Unsafe staging directory.');
  const receipt = path.join(dataDir, 'factory-update-result.json');
  await fs.writeFile(path.join(workspace, 'ready'), '', { flag: 'wx' });
  if (!(await waitFor(() => exists(path.join(workspace, 'armed')), 10000))) return;
  if (!(await waitFor(() => !isAlive(Number(oldPid)), 30000))) {
    await writeJson(receipt, { revision, blocked: true, message: 'Factory did not quit in time. The installed bundle was kept.' });
    await fs.unlink(marker);
    return;
  }
  const result = await swap({
    destination: DESTINATION, workspace, revision, launch,
    verify: async (installed, staged, target) => {
      if (mode === 'release') return verifyReleasePair(installed, staged, pending.installed, target);
      if (await installedRevision(installed) !== pending.installed) {
        throw new Error('The installed revision changed during handoff.');
      }
      await verifyPair(installed, staged, target, workspace, Buffer.from(pending.certificate, 'base64'));
    },
    commit: async (result) => {
      await writeJson(receipt, result);
      await fs.unlink(marker);
    },
  });
  if (!result.blocked) return;
  await writeJson(receipt, result);
  if (result.recovery) return; // Keep the startup interlock and recovery bundle.
  await fs.unlink(marker);
  await rawFs.rm(workspace, { recursive: true, force: true }).catch(() => {});
  try { (await launch(DESTINATION)).release(); } catch {}
}

module.exports = { runHelper };
