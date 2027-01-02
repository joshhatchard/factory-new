const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { createWriteStream, writeFileSync } = require('node:fs');
const { Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const {
  DESTINATION, EXECUTABLE, STAMP, SHA, TOOL_PATH, SYSTEM_ENV, command, certificate, verifyPair, sign, signingIdentity,
  bundleVersion, verifyReleaseBundle, verifyReleasePair, unpackRelease,
} = require('../update/mac');
const { exists, waitFor, writeJson } = require('../update/transaction');
const { mode, UPDATE_DISTRIBUTION, VERSION, releaseTag, releaseAsset, newerVersion } = require('../product');

const { repo: REPO, channel: CHANNEL, arch: ARCH } = UPDATE_DISTRIBUTION;
const API = `repos/${REPO}`;
const POLL_MS = 5 * 60 * 1000;
const MAX_STAGING_FAILURES = 3;
// How often a staged update looks for an idle moment to swap in.
const IDLE_MS = 15 * 1000;
const MAX_DOWNLOAD = 512 * 1024 * 1024;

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
  if (mode !== 'local') throw new Error('Signed bootstrap requires the official Factory source build.');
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

class UpdateStepError extends Error {}

// A fixed-shape error identifier, safe to show and to put in a report.
function errorReason(err) {
  const { code, signal } = err.cause ?? err;
  return Number.isInteger(code) ? `exit ${code}`
    : /^[A-Z][A-Z0-9_]{1,24}$/.test(code ?? '') ? code
    : /^SIG[A-Z0-9]+$/.test(signal ?? '') ? signal : null;
}

async function updateStep(label, action) {
  try {
    return await action();
  } catch (err) {
    if (err instanceof UpdateStepError) throw err;
    const reason = errorReason(err);
    throw new UpdateStepError(`${label} failed${reason ? ` (${reason})` : ''}.`);
  }
}

async function cleanup(label, action, failures) {
  try { await updateStep(label, action); }
  catch (err) { failures.push(err.message); }
}

async function stage({ revision, root, workspace, destination, buildBundle = build, copy, readCertificate, signBundle, verify }) {
  if (!SHA.test(revision)) throw new Error('Invalid update revision.');
  const cert = await updateStep('Read and verify installed signing certificate', () => readCertificate(destination, root));
  const bundle = await buildBundle(revision, root);
  const candidate = path.join(workspace, 'Candidate.app');
  await updateStep('Copy candidate bundle', () => copy(bundle, candidate));
  await updateStep('Write candidate build stamp', () => fs.writeFile(path.join(candidate, STAMP), revision + '\n'));
  await updateStep('Sign candidate bundle', () => signBundle(candidate, signingIdentity(cert)));
  await updateStep('Verify candidate bundle and provenance', () => verify(destination, candidate, revision, root, cert));
  return cert;
}

async function releasePage(page) {
  const response = await fetch(`https://api.github.com/${API}/releases?per_page=100&page=${page}`, {
    headers: { Accept: 'application/vnd.github+json' }, redirect: 'error', signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) throw new Error('The official Factory release list is unavailable.');
  return response.json();
}

async function eligibleRelease(installed, request = releasePage) {
  let next = null;
  for (let page = 1; ; page++) {
    const releases = await request(page);
    if (!Array.isArray(releases)) throw new Error('GitHub returned an invalid Factory release list.');
    for (const release of releases) {
      if (release?.draft !== false || release.prerelease !== false || typeof release.tag_name !== 'string'
          || !release.tag_name.startsWith(CHANNEL + '-')) continue;
      const version = release.tag_name.slice(CHANNEL.length + 1);
      if (!newerVersion(version, next?.version || installed)) continue;
      const name = releaseAsset(version);
      const url = `https://github.com/${REPO}/releases/download/${releaseTag(version)}/${name}`;
      const matches = Array.isArray(release.assets) ? release.assets.filter((asset) => asset?.name === name) : [];
      const [asset] = matches;
      if (matches.length !== 1 || asset.state !== 'uploaded' || asset.browser_download_url !== url
          || !Number.isSafeInteger(asset.id) || asset.id <= 0
          || !Number.isSafeInteger(asset.size) || asset.size <= 0 || asset.size > MAX_DOWNLOAD) continue;
      next = { version, url, id: asset.id, size: asset.size };
    }
    if (releases.length < 100) return next;
  }
}

async function downloadRelease(release, archive) {
  const response = await fetch(release.url, { signal: AbortSignal.timeout(180000) });
  if (!response.ok || !response.body || !response.url.startsWith('https://')) {
    throw new Error('The official Factory download is unavailable.');
  }
  let bytes = 0;
  await pipeline(response.body, new Transform({
    transform(chunk, _encoding, done) {
      bytes += chunk.length;
      done(bytes > release.size ? new Error('Factory download exceeds the expected size.') : null, chunk);
    },
  }), createWriteStream(archive, { flags: 'wx', mode: 0o600 }));
  if (bytes !== release.size) throw new Error('Factory download does not match the expected size.');
}

function updateSource(route, {
  readVersion = bundleVersion, verifyBundle = verifyReleaseBundle, findRelease = eligibleRelease,
  download = downloadRelease, unpack = unpackRelease, verifyRelease = verifyReleasePair,
  findRevision = eligibleRevision, stageLocal = stage,
} = {}) {
  if (route === 'release') return {
    checking: 'Checking the official Factory release channel.',
    preparing: 'Downloading and verifying the signed Factory release.',
    async installed(destination) {
      const version = await readVersion(destination);
      await verifyBundle(destination, version);
      return version;
    },
    async find(installed) {
      const release = await findRelease(installed);
      return release && { revision: release.version, id: release.id, release };
    },
    async stage({ installed, update, workspace, destination }) {
      const archive = path.join(workspace, 'release.zip');
      const unpacked = path.join(workspace, 'release');
      await download(update.release, archive);
      const candidate = await unpack(archive, unpacked);
      await verifyRelease(destination, candidate, installed, update.revision);
      await fs.rename(candidate, path.join(workspace, 'Candidate.app'));
      await fs.rm(unpacked, { recursive: true, force: true });
      await fs.unlink(archive);
      return {};
    },
  };
  if (route === 'local') return {
    checking: 'Checking canonical main and required CI.',
    preparing: 'Building and verifying the signed update.',
    async installed(destination) {
      // A build copied in by hand has no stamp: that is an unknown revision, not a file access problem.
      const installed = (await fs.readFile(path.join(destination, STAMP), 'utf8').catch((err) => {
        if (err.code !== 'ENOENT') throw err;
        throw Object.assign(new Error('Installed revision is unknown. Run the signed bootstrap.'), { reason: 'missing-stamp' });
      })).trim();
      if (!SHA.test(installed)) {
        throw Object.assign(new Error('Installed revision is unknown. Run the signed bootstrap.'), { reason: 'unknown-revision' });
      }
      return installed;
    },
    async find(installed) {
      const revision = await findRevision(installed);
      return revision && { revision };
    },
    async stage({ update, workspace, destination }) {
      const root = await updateStep('Create local build workspace', async () =>
        fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'factory-build-')));
      const failures = [];
      let cert;
      try {
        cert = await stageLocal({
          revision: update.revision, root, workspace, destination,
          copy: (from, to) => command('/usr/bin/ditto', [from, to], { timeout: 120000, message: 'Could not stage the Factory bundle.' }),
          readCertificate: certificate, signBundle: sign, verify: verifyPair,
        });
      } catch (err) {
        failures.push(err.message);
      } finally {
        await cleanup('Remove local build workspace', () => fs.rm(root, { recursive: true, force: true }), failures);
      }
      if (failures.length) throw new UpdateStepError(failures.join(' '));
      return { certificate: cert.toString('base64') };
    },
  };
  return null;
}

function updateFiles(dataDir) {
  return {
    marker: path.join(dataDir, 'factory-update-pending.json'),
    receipt: path.join(dataDir, 'factory-update-result.json'),
    staged: path.join(dataDir, 'factory-update-staged.json'),
  };
}

async function readReceipt(file) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch { return null; }
}

function updateWait(phase, apps, idle) {
  if (!phase) return null;
  if (apps.length) return {
    headline: `Factory update is waiting for ${apps.join(', ')} to stop.`,
    detail: phase === 'staged'
      ? 'The update is ready. It installs when the running managed apps stop, or the next time Factory relaunches.'
      : 'Stop the running managed apps in Factory. The update continues automatically once they stop.',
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

function setup(ctx, {
  route = mode, source = updateSource(route), destination = DESTINATION, platform = process.platform,
  arch = process.arch, execPath = process.execPath, spawnHelper = spawn,
} = {}) {
  const available = !!source && ctx.app.isPackaged && platform === 'darwin'
    && (route !== 'release' || arch === ARCH) && execPath === path.join(destination, EXECUTABLE);
  const { marker, receipt, staged: stagedFile } = updateFiles(ctx.dataDir);
  // Only a directory this updater made, beside the installed bundle.
  const stagingDir = (dir) => typeof dir === 'string' && path.dirname(dir) === path.dirname(destination)
    && path.basename(dir).startsWith('.factory-update-');
  let stagedAt = null;
  const enabled = () => available && ctx.getConfig().settings.selfUpdate === true;
  let message = available ? 'Waiting to check for Factory updates.' : 'Requires Factory installed in /Applications.';
  if (!source) message = 'This build uses manual Factory updates.';
  let revision = null;
  let error = false;
  let running = false;
  let handedOff = false;
  let generation = 0;
  let waitPhase = null;
  let installed = null;
  let checkedAt = null;
  let phase = 'unchecked';
  let failure = null;
  let stagingFailure = null;
  const status = (text, failed = false, nextPhase = 'unchecked', evidence = null) => {
    phase = nextPhase;
    waitPhase = ['available', 'staged'].includes(phase) ? phase : null;
    failure = evidence;
    message = text;
    error = failed;
    ctx.broadcast();
  };

  async function discardStaged() {
    const saved = await readReceipt(stagedFile);
    stagedAt = null;
    if (!saved) return;
    if (stagingDir(saved.workspace)) await fs.rm(saved.workspace, { recursive: true, force: true }).catch(() => {});
    await fs.unlink(stagedFile).catch(() => {});
  }

  // A candidate staged earlier, even before a relaunch, if it is still the
  // update to install. The helper verifies it again before the swap.
  async function reusableStaged(update) {
    const saved = await readReceipt(stagedFile);
    if (saved && saved.route === route && saved.installed === installed && saved.revision === update.revision
        && saved.id === update.id && stagingDir(saved.workspace) && await exists(path.join(saved.workspace, 'Candidate.app'))) return saved;
    await discardStaged();
    return null;
  }

  async function poll() {
    if (!enabled() || running || handedOff || ctx.isQuitting()) return;
    running = true;
    const attempt = generation;
    const permitted = () => enabled() && attempt === generation && !ctx.isQuitting();
    let workspace;
    let sealed = false;
    let ownsMarker = false;
    let helper;
    let keep = false; // a verified candidate that waits for an idle moment
    let step = 'handoff';
    let code = 'handoff-pending';
    let previous;
    let staging = false;
    const failures = [];
    let evidence = {};
    try {
      if (await exists(marker)) throw new Error('An update handoff needs attention. See the self-update guide.');
      step = 'installed-build';
      code = 'step-failed';
      revision = null;
      status(source.checking, false, 'checking');
      installed = await source.installed(destination);
      step = 'check';
      const update = await source.find(installed);
      checkedAt = Date.now();
      revision = update?.revision ?? null;
      previous = stagingFailure ?? await readReceipt(receipt);
      if (!revision) {
        await discardStaged();
        status(previous?.revision === installed && !previous.blocked ? previous.message : 'Factory is up to date.', false, 'current');
        return;
      }
      if (previous?.blocked && previous.revision === revision) {
        await discardStaged();
        status(previous.detail ? `${previous.message} ${previous.detail}` : previous.message, true, 'failed', { step: previous.stagingFailures ? 'stage' : 'install', code: 'install-blocked' });
        return;
      }
      if (!permitted()) return;
      let ready = await reusableStaged(update);
      if (!ready) {
        step = 'stage';
        status(source.preparing, false, 'preparing');
        staging = true;
        workspace = await updateStep('Create update workspace', () => fs.mkdtemp(path.join(path.dirname(destination), '.factory-update-')));
        await updateStep('Restrict update workspace access', () => fs.chmod(workspace, 0o700));
        const proof = await source.stage({ installed, update, workspace, destination });
        staging = false;
        ready = { route, installed, revision, id: update.id, workspace, proof, stagedAt: Date.now() };
        await updateStep('Save the staged update', () => writeJson(stagedFile, ready));
      }
      workspace = ready.workspace;
      stagedAt = ready.stagedAt;
      const { proof } = ready;
      keep = true;
      const waitForApps = () => status('Update staged. It installs when managed apps stop or Factory relaunches.', false, 'staged');
      if (!permitted()) return;
      if (ctx.updateRunnersActive()) return waitForApps();
      sealed = true;
      ctx.setUpdateHold(true);
      status('Update staged.', false, 'staged');
      const drained = await waitFor(() => !permitted() || (ctx.updateIdle() && !ctx.updateRunnersActive()), 120000);
      if (!permitted()) return;
      if (!drained) {
        if (ctx.updateRunnersActive()) return waitForApps();
        status('Factory jobs did not finish in time. The update will retry later.', true, 'drain-retry');
        return;
      }
      step = 'check';
      const latest = await source.find(installed);
      checkedAt = Date.now();
      if (!latest || latest.revision !== revision || latest.id !== update.id) {
        keep = false;
        status('The available update changed while staging. Factory will retry.', true, 'changed');
        return;
      }
      if (!permitted()) return;
      step = 'handoff';
      // From here the handoff owns the workspace.
      keep = false;
      await fs.unlink(stagedFile).catch(() => {});
      await writeJson(marker, { workspace, revision, installed, pid: process.pid, mode: route, ...proof }, { flag: 'wx' });
      ownsMarker = true;
      helper = spawnHelper(execPath, ['--factory-update-helper', workspace, String(process.pid), revision], {
        env: SYSTEM_ENV, detached: true, stdio: 'ignore',
      });
      helper.on('error', () => {});
      if (!(await waitFor(() => exists(path.join(workspace, 'ready')), 5000))) throw new Error('The signed update helper could not start.');
      if (!permitted()) return;
      writeFileSync(path.join(workspace, 'armed'), '', { flag: 'wx' });
      handedOff = true;
      helper.unref();
      status('Restarting Factory to install the verified update.', false, 'installing');
      ctx.app.quit();
    } catch (err) {
      if (step === 'installed-build' && route === 'local' && err.reason === 'missing-stamp') {
        installed = null;
        status('The local build stamp is missing. Run the signed bootstrap to enable updates.', true, 'bootstrap-required');
      } else if (err instanceof UpdateCiPending) {
        checkedAt = Date.now();
        status(`${err.message} Factory checks again automatically.`, false, 'ci');
      } else {
        // The step alone does not say why the installed build could not be read.
        if (step === 'installed-build') {
          const cause = err.reason ?? errorReason(err);
          evidence = { route, ...(cause ? { cause } : {}) };
        }
        failures.push(err.code ? 'Update could not access its files. Check macOS permissions and the self-update guide.' : err.message);
      }
    } finally {
      if (!handedOff) {
        if (helper) await cleanup('Stop update helper', () => helper.kill(), failures);
        if (ownsMarker) await cleanup('Remove update handoff marker', () => fs.unlink(marker), failures);
        if (sealed) { ctx.setUpdateHold(false); ctx.broadcast(); }
        const beforeCleanup = failures.length;
        if (workspace && !keep) {
          await cleanup('Remove update workspace', () => fs.rm(workspace, { recursive: true, force: true }), failures);
          await fs.unlink(stagedFile).catch(() => {});
        }
        if (failures.length) {
          const detail = failures.join(' ');
          if (staging || failures.length > beforeCleanup) {
            const count = previous?.revision === revision && Number.isInteger(previous.stagingFailures)
              ? previous.stagingFailures + 1 : 1;
            const blocked = count >= MAX_STAGING_FAILURES || failures.length > beforeCleanup;
            const summary = blocked ? 'Staging stopped for this update. See the self-update guide.'
              : `Staging attempt ${count} of ${MAX_STAGING_FAILURES} failed. Factory checks again automatically.`;
            stagingFailure = { revision, blocked, stagingFailures: count, message: summary, detail };
            await cleanup('Save update result', () => writeJson(receipt, stagingFailure), failures);
            status(`${summary} ${failures.join(' ')}`, true, 'failed', { step: 'stage', code: 'step-failed', at: Date.now() });
          } else status(detail, true, 'failed', { step, code, ...evidence, at: Date.now() });
        }
      }
      running = false;
    }
  }

  return {
    state: () => {
      const active = enabled();
      const wait = active && waitPhase ? updateWait(waitPhase, ctx.updateRunningApps(), ctx.updateIdle()) : null;
      const health = {
        phase: !available ? 'unavailable' : !active ? 'off' : phase,
        installed: typeof installed === 'string' && (route === 'local' ? SHA : VERSION).test(installed) ? installed : null,
        checkedAt,
        failure: active && phase === 'failed' ? failure : null,
        managedAppIds: active && waitPhase ? ctx.updateRunningAppIds?.() ?? [] : [],
        stagedAt: active && phase === 'staged' ? stagedAt : null,
        jobsDraining: active && phase === 'staged' && !ctx.updateIdle(),
      };
      return { updater: { health, available, revision, mode: route, error: active && error, wait, message: available && !active ? 'Automatic Factory updates are off.' : message } };
    },
    start() {
      if (!available) return;
      // The installed executable and the stamp beside it are independent of
      // any candidate. This local read also works with automatic updates off.
      if (route === 'local') {
        void fs.readFile(path.join(destination, STAMP), 'utf8').then((stamp) => {
          if (!installed && SHA.test(stamp.trim())) {
            installed = stamp.trim();
            ctx.broadcast();
          }
        }).catch(() => {});
      }
      const timer = setInterval(poll, POLL_MS);
      const first = setTimeout(poll, 10000);
      const idle = setInterval(() => this.whenIdle(), IDLE_MS);
      ctx.app.once('will-quit', () => { clearTimeout(first); clearInterval(timer); clearInterval(idle); });
    },
    // Swap a staged update in as soon as nothing would be interrupted.
    whenIdle() {
      if (phase === 'staged' && !running && !ctx.updateRunnersActive() && ctx.updateIdle()) return poll();
    },
    onSettings(key) {
      if (key === 'selfUpdate') { generation++; return poll(); }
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
  const route = pending.mode ?? 'local'; // Older local helpers have no mode field.
  if (!trial || trial !== pending.workspace || !/^\/Applications\/\.factory-update-[\w]+$/.test(trial)
      || process.execPath !== path.join(DESTINATION, EXECUTABLE)
      || !mode || route !== mode) {
    throw new Error('Factory has a pending update handoff. See the self-update guide if it does not finish.');
  }
  if (route === 'release') {
    if (!VERSION.test(pending.revision)) throw new Error('Invalid Factory release handoff.');
    await verifyReleaseBundle(DESTINATION, pending.revision);
  } else if ((await fs.readFile(path.join(DESTINATION, STAMP), 'utf8')).trim() !== pending.revision) {
    throw new Error('Installed Factory does not match the pending update revision.');
  }
  return async () => {
    await fs.writeFile(path.join(trial, 'ack'), '', { flag: 'wx' });
    if (!(await waitFor(async () => await exists(path.join(trial, 'commit')) && !(await exists(marker)), 15000))) {
      throw new Error('Factory update did not commit.');
    }
  };
}

module.exports = { setup, startupTrial, updateFiles, eligibleRevision, eligibleRelease, verifyBootstrap, stage, updateSource, updateWait };
