const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { writeFileSync } = require('node:fs');
const { DESTINATION, EXECUTABLE, STAMP, SHA, TOOL_PATH, SYSTEM_ENV, command, certificate, verifyPair, sign, signingIdentity } = require('../update/mac');
const { exists, waitFor, writeJson } = require('../update/transaction');
const { product, UPDATE_DISTRIBUTION } = require('../product');

const { repo: REPO } = UPDATE_DISTRIBUTION;
const API = `repos/${REPO}`;
const POLL_MS = 5 * 60 * 1000;

function github(args, options) {
  return command('gh', ['api', '--hostname', 'github.com', ...args], {
    env: { ...SYSTEM_ENV, GH_PROMPT_DISABLED: '1' },
    message: 'GitHub update evidence is unavailable. Check gh login and repository access.',
    ...options,
  });
}

async function api(endpoint) {
  const body = await github([endpoint]);
  try { return JSON.parse(body); }
  catch { throw new Error('GitHub returned invalid update evidence.'); }
}

async function canonicalMain(request) {
  const ref = await request(`${API}/git/ref/heads/main`);
  const revision = ref?.object?.sha;
  if (ref?.ref !== 'refs/heads/main' || ref.object?.type !== 'commit' || !SHA.test(revision || '')) {
    throw new Error('GitHub did not return the canonical main commit.');
  }
  return revision;
}

async function eligibleRevision(installed, request = api) {
  const revision = await canonicalMain(request);
  if (revision === installed) return null;
  const comparison = await request(`${API}/compare/${installed}...${revision}?per_page=1`);
  if (comparison?.status !== 'ahead' || comparison.merge_base_commit?.sha !== installed) {
    throw new Error('Installed Factory is not an ancestor of canonical main. Run the signed bootstrap.');
  }
  await verifyCI(revision, request);
  return revision;
}

async function verifyBootstrap(revision) {
  if (!product.supportsSelfUpdate) throw new Error('Signed bootstrap requires the official Factory build.');
  if (revision !== await canonicalMain(api)) throw new Error('Bootstrap checkout must match the canonical main tip.');
  await verifyCI(revision, api);
}

class UpdateCiPending extends Error {}

async function verifyCI(revision, request) {
  const runs = await request(`${API}/actions/workflows/ci.yml/runs?branch=main&event=push&head_sha=${revision}&per_page=1`);
  const run = runs?.workflow_runs?.[0];
  const validRun = run?.head_sha === revision && run.head_branch === 'main' && run.event === 'push'
    && run.path === '.github/workflows/ci.yml' && run.repository?.full_name === REPO
    && run.head_repository?.full_name === REPO && run.status === 'completed' && run.conclusion === 'success'
    && Number.isSafeInteger(run.id) && run.id > 0 && Number.isSafeInteger(run.run_attempt) && run.run_attempt > 0;
  if (!validRun) throw new UpdateCiPending('Waiting for a successful CI push run on this exact main revision.');
  const checks = await request(`${API}/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`);
  const required = Array.isArray(checks?.jobs) ? checks.jobs.filter((job) => job?.name === 'test') : [];
  if (checks?.total_count !== checks?.jobs?.length || required?.length !== 1
      || required[0].head_sha !== revision || required[0].status !== 'completed' || required[0].conclusion !== 'success') {
    throw new UpdateCiPending('The required CI test job has not succeeded on this exact main revision.');
  }
}

async function build(revision, root) {
  const source = path.join(root, 'source');
  const home = path.join(root, 'home');
  await fs.mkdir(source);
  await fs.mkdir(home);
  const archive = path.join(root, 'source.tar.gz');
  await fs.writeFile(archive, await github([`${API}/tarball/${revision}`], {
    encoding: 'buffer', maxBuffer: 32 * 1024 * 1024, timeout: 60000,
  }));
  await command('/usr/bin/tar', ['-xzf', archive, '--strip-components', '1', '-C', source], {
    message: 'Could not unpack the verified Factory source.',
  });
  const env = { PATH: TOOL_PATH, HOME: home, TMPDIR: root, CSC_IDENTITY_AUTO_DISCOVERY: 'false' };
  const steps = [
    ['npm', ['ci', '--no-audit', '--no-fund'], 'Dependency installation failed. Check Node and registry access.'],
    ['npm', ['run', 'ui:build'], 'Factory UI build failed.'],
    ['node', [path.join(source, 'node_modules/electron-builder/cli.js'), '--mac', 'dir', '--publish', 'never'], 'macOS packaging failed.'],
  ];
  for (const [file, args, message] of steps) {
    await new Promise((resolve, reject) => {
      const child = spawn(file, args, {
        env,
        cwd: source, detached: true, stdio: 'ignore',
      });
      const timer = setTimeout(() => {
        try { process.kill(-child.pid, 'SIGKILL'); } catch {}
        reject(new Error(message));
      }, 5 * 60 * 1000);
      child.on('error', () => { clearTimeout(timer); reject(new Error(message)); });
      child.on('exit', (code) => { clearTimeout(timer); if (code === 0) resolve(); else reject(new Error(message)); });
    });
  }
  const dist = path.join(source, 'dist');
  const outputs = (await fs.readdir(dist)).filter((name) => /^mac(?:-arm64|-x64)?$/.test(name));
  if (outputs.length !== 1) throw new Error('Expected exactly one macOS Factory bundle.');
  return path.join(dist, outputs[0], 'Factory.app');
}

async function stage({ revision, root, workspace, destination, buildBundle = build, copy, readCertificate, signBundle, verify }) {
  if (!SHA.test(revision)) throw new Error('Invalid update revision.');
  const cert = await readCertificate(destination, root);
  const bundle = await buildBundle(revision, root);
  const candidate = path.join(workspace, 'Candidate.app');
  await copy(bundle, candidate);
  await fs.writeFile(path.join(candidate, STAMP), revision + '\n');
  await signBundle(candidate, signingIdentity(cert));
  await verify(destination, candidate, revision, root, cert);
  return cert;
}

function updateFiles(dataDir) {
  return {
    marker: path.join(dataDir, 'factory-update-pending.json'),
    receipt: path.join(dataDir, 'factory-update-result.json'),
  };
}

async function readReceipt(file) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch { return null; }
}

function updateWait(phase, apps, idle) {
  if (!phase) return null;
  if (apps.length) return {
    headline: `Factory update is waiting for ${apps.join(', ')} to stop.`,
    detail: 'Stop the running managed apps in Factory. The update continues automatically once they stop.',
  };
  if (phase === 'available') return {
    headline: 'Factory update is waiting for its next check.',
    detail: 'Factory checks again automatically.',
  };
  if (!idle) return {
    headline: 'Factory update is waiting for Factory jobs to finish.',
    detail: 'The update continues automatically when those jobs finish.',
  };
  return {
    headline: 'Factory is preparing to install the update.',
    detail: 'Factory continues automatically.',
  };
}

function setup(ctx) {
  const available = product.supportsSelfUpdate && ctx.app.isPackaged && process.platform === 'darwin'
    && process.execPath === path.join(DESTINATION, EXECUTABLE);
  const { marker, receipt } = updateFiles(ctx.dataDir);
  const enabled = () => available && ctx.getConfig().settings.selfUpdate === true;
  let message = available ? 'Waiting to check canonical main.' : 'Requires Factory installed in /Applications.';
  if (!product.supportsSelfUpdate) message = 'This build uses manual Factory updates.';
  let revision = null;
  let error = false;
  let running = false;
  let handedOff = false;
  let generation = 0;
  let waitPhase = null;
  const status = (text, failed = false, phase = null) => {
    waitPhase = phase;
    message = text;
    error = failed;
    ctx.broadcast();
  };

  async function poll() {
    if (!enabled() || running || handedOff || ctx.isQuitting()) return;
    running = true;
    const attempt = generation;
    const permitted = () => enabled() && attempt === generation && !ctx.isQuitting();
    let workspace;
    let root;
    let sealed = false;
    let ownsMarker = false;
    let helper;
    try {
      if (await exists(marker)) throw new Error('An update handoff needs attention. See the bootstrap guide.');
      const installed = (await fs.readFile(path.join(DESTINATION, STAMP), 'utf8')).trim();
      if (!SHA.test(installed)) throw new Error('Installed revision is unknown. Run the signed bootstrap.');
      status('Checking canonical main and required CI.');
      revision = await eligibleRevision(installed);
      const previous = await readReceipt(receipt);
      if (!revision) {
        status(previous?.revision === installed ? previous.message : 'Factory is up to date.');
        return;
      }
      if (previous?.blocked && previous.revision === revision) {
        status(previous.detail ? `${previous.message} ${previous.detail}` : previous.message, true);
        return;
      }
      if (!permitted()) return;
      if (ctx.updateRunnersActive()) {
        status('Update available.', false, 'available');
        return;
      }
      status('Building and verifying the signed update.');
      workspace = await fs.mkdtemp('/Applications/.factory-update-').catch(() => {
        throw new Error('Cannot stage in /Applications. Check directory write access and App Management permission.');
      });
      await fs.chmod(workspace, 0o700);
      root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'factory-build-'));
      const cert = await stage({
        revision, root, workspace, destination: DESTINATION,
        copy: (from, to) => command('/usr/bin/ditto', [from, to], { timeout: 120000, message: 'Could not stage the Factory bundle.' }),
        readCertificate: certificate, signBundle: sign, verify: verifyPair,
      });
      await fs.rm(root, { recursive: true, force: true });
      root = null;
      if (!permitted()) return;
      sealed = true;
      ctx.setUpdateHold(true);
      status('Update staged.', false, 'staged');
      const drained = await waitFor(() => !permitted() || (ctx.updateIdle() && !ctx.updateRunnersActive()), 120000);
      if (!permitted()) return;
      if (!drained) {
        if (ctx.updateRunnersActive()) {
          status('Update available.', false, 'available');
          return;
        }
        throw new Error('Factory jobs did not finish in time. The update will retry later.');
      }
      if (await eligibleRevision(installed) !== revision) throw new Error('Main changed while staging. The update will retry.');
      if (!permitted()) return;
      await writeJson(marker, { workspace, revision, installed, pid: process.pid, certificate: cert.toString('base64') }, { flag: 'wx' });
      ownsMarker = true;
      helper = spawn(process.execPath, ['--factory-update-helper', workspace, String(process.pid), revision], {
        env: SYSTEM_ENV, detached: true, stdio: 'ignore',
      });
      helper.on('error', () => {});
      if (!(await waitFor(() => exists(path.join(workspace, 'ready')), 5000))) throw new Error('The signed update helper could not start.');
      if (!permitted()) return;
      writeFileSync(path.join(workspace, 'armed'), '', { flag: 'wx' });
      handedOff = true;
      helper.unref();
      status('Restarting Factory to install the verified update.');
      ctx.app.quit();
    } catch (err) {
      if (err instanceof UpdateCiPending) status(`${err.message} Factory checks again automatically.`);
      else status(err.code ? 'Update could not access its files. Check the signed bootstrap and macOS permissions.' : err.message, true);
    } finally {
      if (!handedOff) {
        helper?.kill();
        if (ownsMarker) await fs.unlink(marker).catch(() => {});
        if (sealed) { ctx.setUpdateHold(false); ctx.broadcast(); }
        if (workspace) await fs.rm(workspace, { recursive: true, force: true }).catch(() => {});
      }
      if (root) await fs.rm(root, { recursive: true, force: true }).catch(() => {});
      running = false;
    }
  }

  return {
    state: () => {
      const active = enabled();
      const wait = active && waitPhase ? updateWait(waitPhase, ctx.updateRunningApps(), ctx.updateIdle()) : null;
      return { updater: { available, revision, error: active && error, wait, message: available && !active ? 'Automatic Factory updates are off.' : message } };
    },
    start() {
      if (!available) return;
      const timer = setInterval(poll, POLL_MS);
      const first = setTimeout(poll, 10000);
      ctx.app.once('will-quit', () => { clearTimeout(first); clearInterval(timer); });
    },
    onSettings(key) {
      if (key === 'selfUpdate') { generation++; void poll(); }
    },
  };
}

async function startupTrial(dataDir) {
  const { marker } = updateFiles(dataDir);
  const trial = process.env.FACTORY_UPDATE_TRIAL;
  delete process.env.FACTORY_UPDATE_TRIAL;
  if (!(await exists(marker))) {
    if (trial) throw new Error('Factory update trial has no handoff marker.');
    return null;
  }
  const pending = JSON.parse(await fs.readFile(marker, 'utf8'));
  if (!trial || trial !== pending.workspace || !/^\/Applications\/\.factory-update-[\w]+$/.test(trial)
      || process.execPath !== path.join(DESTINATION, EXECUTABLE)
      || (await fs.readFile(path.join(DESTINATION, STAMP), 'utf8')).trim() !== pending.revision) {
    throw new Error('Factory has a pending update handoff. See the bootstrap guide if it does not finish.');
  }
  return async () => {
    await fs.writeFile(path.join(trial, 'ack'), '', { flag: 'wx' });
    if (!(await waitFor(async () => await exists(path.join(trial, 'commit')) && !(await exists(marker)), 15000))) {
      throw new Error('Factory update did not commit.');
    }
  };
}

module.exports = { setup, startupTrial, updateFiles, eligibleRevision, verifyBootstrap, stage, updateWait };
