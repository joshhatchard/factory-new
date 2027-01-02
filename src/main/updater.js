const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { createWriteStream, writeFileSync, readFileSync, existsSync, unlinkSync } = require('node:fs');
const { Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const {
  DESTINATION, EXECUTABLE, STAMP, SHA, TOOL_PATH, SYSTEM_ENV, command, certificate, verifyPair, sign, signingIdentity,
  installedRevision, bundleVersion, verifyReleaseBundle, verifyReleasePair, unpackRelease,
} = require('../update/mac');
const { exists, waitFor, writeJson } = require('../update/transaction');
const rawFs = require('../update/rawFs').promises;
const { report, note, inspect, shortPath } = require('./errors');
const { mode, UPDATE_DISTRIBUTION, VERSION, releaseTag, releaseAsset, newerVersion } = require('../product');

const { repo: REPO, channel: CHANNEL, arch: ARCH } = UPDATE_DISTRIBUTION;
const API = `repos/${REPO}`;
const POLL_MS = 5 * 60 * 1000;
const MAX_STAGING_FAILURES = 3;
// How often a staged update looks for an idle moment to swap in.
const IDLE_MS = 15 * 1000;
const MAX_DOWNLOAD = 512 * 1024 * 1024;
const STEP_NAMES = {
  'installed-build': 'Reading the installed Factory version',
  check: 'Checking for a Factory update',
  stage: 'Preparing the Factory update',
  handoff: 'Handing over to the update helper',
};
const removeTree = (dir) => rawFs.rm(dir, { recursive: true, force: true });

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
  const env = { PATH: TOOL_PATH, HOME: home, TMPDIR: root, CSC_IDENTITY_AUTO_DISCOVERY: 'false', FACTORY_BUILD_COMMIT: revision };
  const steps = [
    ['npm', ['ci', '--no-audit', '--no-fund'], 'Dependency installation failed. Check Node and registry access.'],
    ['npm', ['run', 'ui:build'], 'Factory UI build failed.'],
    ['node', [path.join(source, 'node_modules/electron-builder/cli.js'), '--mac', 'dir', '--publish', 'never'], 'macOS packaging failed.'],
  ];
  for (const [file, args, message] of steps) {
    await new Promise((resolve, reject) => {
      const child = spawn(file, args, {
        env,
        cwd: source, detached: true, stdio: ['ignore', 'pipe', 'pipe'],
      });
      // The end of the output is the only evidence of why a build failed.
      let output = '';
      for (const stream of [child.stdout, child.stderr]) stream?.on('data', (data) => { output = (output + data).slice(-4000); });
      const failed = (code) => Object.assign(new Error(message), { code, stderr: output });
      const timer = setTimeout(() => {
        try { process.kill(-child.pid, 'SIGKILL'); } catch {}
        reject(failed('ETIMEDOUT'));
      }, 5 * 60 * 1000);
      child.on('error', (err) => { clearTimeout(timer); reject(new Error(message, { cause: err })); });
      child.on('close', (code) => { clearTimeout(timer); if (code === 0) resolve(); else reject(failed(code)); });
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

// Names the step that failed and keeps the original error as its cause.
async function updateStep(label, action) {
  try {
    return await action();
  } catch (err) {
    if (err instanceof UpdateStepError) throw err;
    const reason = errorReason(err);
    throw Object.assign(new UpdateStepError(`${label} failed${reason ? ` (${reason})` : ''}.`, { cause: err }), { updateStep: label });
  }
}

async function cleanup(label, action, failures) {
  try { await updateStep(label, action); }
  catch (err) { failures.push(err); }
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
      await removeTree(unpacked);
      await fs.unlink(archive);
      return {};
    },
  };
  if (route === 'local') return {
    checking: 'Checking canonical main and required CI.',
    preparing: 'Building and verifying the signed update.',
    installed: (destination) => installedRevision(destination),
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
        failures.push(err);
      } finally {
        await cleanup('Remove local build workspace', () => removeTree(root), failures);
      }
      if (failures.length) throw Object.assign(failures[0], { also: failures.slice(1) });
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

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (err) { return err.code !== 'ESRCH'; }
}

// A handoff marker whose workspace is gone can never finish, and it stops
// Factory from starting. Safe to run before the app does.
function clearOrphanMarker(marker) {
  try {
    const { workspace } = JSON.parse(readFileSync(marker, 'utf8'));
    if (typeof workspace !== 'string' || existsSync(workspace)) return false;
    unlinkSync(marker);
    console.log(`Cleared an update marker whose workspace is gone: ${shortPath(workspace)}`);
    return true;
  } catch { return false; }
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
  tempDir = destination === DESTINATION ? os.tmpdir() : null,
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
  let severity = 'routine';
  let stagingFailure = null;
  const status = (text, failed = false, nextPhase = 'unchecked', evidence = null) => {
    phase = nextPhase;
    if (failed) note(text, undefined, { what: 'Factory update', step: nextPhase });
    waitPhase = ['available', 'staged'].includes(phase) ? phase : null;
    failure = evidence;
    if (!failed) severity = 'routine';
    message = text;
    error = failed;
    ctx.broadcast();
  };

  async function discardStaged() {
    const saved = await readReceipt(stagedFile);
    stagedAt = null;
    if (!saved) return;
    if (stagingDir(saved.workspace)) await removeTree(saved.workspace).catch((err) => console.warn(`Could not remove a staged update: ${shortPath(err.message)}`));
    await fs.unlink(stagedFile).catch(() => {});
  }

  // Removes workspaces and build folders an earlier run left behind. Anything
  // holding a previous app bundle, or still referenced, is kept.
  async function sweepLeftovers() {
    const keep = new Set([(await readReceipt(stagedFile))?.workspace, (await readReceipt(marker))?.workspace]);
    const backup = (await readReceipt(receipt))?.backup;
    if (backup) keep.add(path.dirname(backup));
    let removed = 0;
    async function sweep(parent, pattern, stale) {
      for (const name of await fs.readdir(parent).catch(() => [])) {
        const dir = path.join(parent, name);
        if (!pattern.test(name) || keep.has(dir)) continue;
        try {
          const info = await fs.lstat(dir);
          if (!info.isDirectory() || info.uid !== process.getuid() || !(await stale(dir, info))) continue;
          await removeTree(dir);
          removed++;
        } catch (err) { console.warn(`Could not clear a leftover update folder: ${shortPath(err.message)}`); }
      }
    }
    await sweep(path.dirname(destination), /^\.factory-update-\w+$/, async (dir) => !(await exists(path.join(dir, 'Previous.app'))));
    if (tempDir) await sweep(tempDir, /^factory-build-\w+$/, async (_dir, info) => Date.now() - info.mtimeMs > 60 * 60 * 1000);
    if (removed) console.log(`Cleared ${removed} leftover update folder(s).`);
  }

  // A marker left while this Factory is running normally has no helper behind it.
  async function clearStaleHandoff() {
    const pending = await readReceipt(marker);
    const workspace = stagingDir(pending?.workspace) ? pending.workspace : null;
    if (workspace && await exists(path.join(workspace, 'Previous.app'))) {
      throw Object.assign(new Error('An update handoff did not finish.'), { explain: {
        cause: `an earlier update stopped part way. The previous app is saved in ${shortPath(workspace)}.`,
        action: `Check Factory works, then delete ${shortPath(marker)} to allow updates again.`,
        severity: 'urgent',
      } });
    }
    if (pending && workspace && await exists(workspace) && pending.pid !== process.pid && alive(pending.pid)) {
      throw Object.assign(new Error('Another update handoff is running.'), { explain: {
        cause: `another Factory process (${pending.pid}) is still handing over an update.`, action: 'Factory checks again automatically.',
      } });
    }
    await fs.unlink(marker);
    console.log('Cleared a stale update handoff marker.');
  }

  // Failures that clearing leftover state or simply trying again can fix.
  function healable(err) {
    const { code, path: file } = inspect(err);
    if (['EBUSY', 'ENOTEMPTY', 'network', 'timeout'].includes(code)) return true;
    return code === 'ENOENT' && !!file && ownedPath(file);
  }

  function ownedPath(file) {
    return /\/(\.factory-update-|factory-build-)\w/.test(file) || file.startsWith(ctx.dataDir + path.sep);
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
    try {
      await sweepLeftovers().catch((err) => console.warn(`Could not clear leftover update files: ${shortPath(err.message)}`));
      // One automatic retry, then the error is shown with what was tried.
      if (await run(false)) {
        await sweepLeftovers().catch(() => {});
        await run(true);
      }
    } finally {
      running = false;
    }
  }

  // Resolves true when the failure should be retried straight away.
  async function run(retried) {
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
    let retry = false;
    let problem = null;
    const failures = [];
    let origin = {}; // route and cause of an installed-build failure
    try {
      if (await exists(marker)) await clearStaleHandoff();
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
        return false;
      }
      if (previous?.blocked && previous.revision === revision) {
        await discardStaged();
        status(previous.detail ? `${previous.message} ${previous.detail}` : previous.message, true, 'failed', { step: previous.stagingFailures ? 'stage' : 'install', code: 'install-blocked' });
        return false;
      }
      if (!permitted()) return false;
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
      if (!permitted()) return false;
      if (ctx.updateRunnersActive()) { waitForApps(); return false; }
      sealed = true;
      ctx.setUpdateHold(true);
      status('Update staged.', false, 'staged');
      const drained = await waitFor(() => !permitted() || (ctx.updateIdle() && !ctx.updateRunnersActive()), 120000);
      if (!permitted()) return false;
      if (!drained) {
        if (ctx.updateRunnersActive()) waitForApps();
        else status('Factory jobs did not finish within two minutes. The update retries automatically.', true, 'drain-retry');
        return false;
      }
      step = 'check';
      const latest = await source.find(installed);
      checkedAt = Date.now();
      if (!latest || latest.revision !== revision || latest.id !== update.id) {
        keep = false;
        status('The available update changed while staging. Factory will retry.', true, 'changed');
        return false;
      }
      if (!permitted()) return false;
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
      if (!permitted()) return false;
      writeFileSync(path.join(workspace, 'armed'), '', { flag: 'wx' });
      handedOff = true;
      helper.unref();
      status('Restarting Factory to install the verified update.', false, 'installing');
      ctx.app.quit();
    } catch (err) {
      if (step === 'installed-build' && route === 'local' && err.reason === 'missing-stamp') {
        installed = null;
        const explained = report(err, { what: STEP_NAMES[step], step });
        severity = explained.severity;
        status(explained.message, true, 'bootstrap-required');
      } else if (err instanceof UpdateCiPending) {
        checkedAt = Date.now();
        status(`${err.message} Factory checks again automatically.`, false, 'ci');
      } else {
        // The step alone does not say why the installed build could not be read.
        if (step === 'installed-build') {
          const cause = err.reason ?? inspect(err).system ?? errorReason(err);
          origin = { route, ...(cause ? { cause } : {}) };
        }
        problem = err;
        retry = !retried && permitted() && healable(err);
        if (retry) console.warn(`Update attempt failed, clearing leftovers and retrying: ${shortPath(err.stack || err.message)}`);
      }
    } finally {
      if (!handedOff) {
        if (helper) await cleanup('Stop update helper', () => helper.kill(), failures);
        if (ownsMarker) await cleanup('Remove update handoff marker', () => fs.unlink(marker), failures);
        if (sealed) { ctx.setUpdateHold(false); ctx.broadcast(); }
        const beforeCleanup = failures.length;
        if (workspace && (!keep || retry)) {
          await cleanup('Remove update workspace', () => removeTree(workspace), failures);
          await fs.unlink(stagedFile).catch(() => {});
        }
        if (failures.length) retry = false; // a failed clean-up is shown with the error
        if (!retry && (problem || failures.length)) {
          const tried = retried ? 'Factory cleared leftover update files and retried once' : '';
          const describe = (err) => report(err.updateStep ? err.cause : err, {
            what: err.updateStep || /^(.+?) failed \(/.exec(err.message)?.[1] || STEP_NAMES[step], step, tried, retries: true,
            owned: ownedPath(inspect(err).path || ''),
          });
          const described = [...(problem ? [problem] : []), ...failures].map(describe);
          const detail = described.map((item) => item.message).join(' ');
          const evidence = { step: staging ? 'stage' : step, code: staging ? 'step-failed' : code, ...origin, at: Date.now() };
          severity = described.some((item) => item.severity === 'urgent') ? 'urgent' : 'routine';
          if (staging || failures.length > beforeCleanup) {
            const count = previous?.revision === revision && Number.isInteger(previous.stagingFailures)
              ? previous.stagingFailures + 1 : 1;
            const blocked = count >= MAX_STAGING_FAILURES || failures.length > beforeCleanup;
            const summary = blocked ? `Factory stopped trying to prepare this update after ${count} failed attempt(s). The next commit on main is tried afresh.`
              : `Staging attempt ${count} of ${MAX_STAGING_FAILURES} failed. Factory checks again automatically.`;
            stagingFailure = { revision, blocked, stagingFailures: count, message: summary, detail };
            await cleanup('Save update result', () => writeJson(receipt, stagingFailure), failures);
            status(`${summary} ${detail}`, true, 'failed', { ...evidence, step: 'stage' });
          } else status(detail, true, 'failed', evidence);
        }
      }
    }
    return retry;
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
      return { updater: { health, available, revision, mode: route, error: active && error, severity, wait, message: available && !active ? 'Automatic Factory updates are off.' : message } };
    },
    start() {
      if (!available) return;
      // The installed executable and the stamp beside it are independent of
      // any candidate. This local read also works with automatic updates off.
      if (route === 'local') {
        void installedRevision(destination).then((current) => {
          if (!installed) {
            installed = current;
            ctx.broadcast();
          }
        }).catch((err) => console.warn(`Could not read the installed build stamp: ${shortPath(err.message)}`));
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
    throw new Error(`Factory could not start because an update handoff is pending and does not match this launch. Quit Factory and open it again. If it repeats, delete ${shortPath(marker)}.`);
  }
  if (route === 'release') {
    if (!VERSION.test(pending.revision)) throw new Error('Invalid Factory release handoff.');
    await verifyReleaseBundle(DESTINATION, pending.revision);
  } else if (await installedRevision(DESTINATION) !== pending.revision) {
    throw new Error('Installed Factory does not match the pending update revision.');
  }
  return async () => {
    await fs.writeFile(path.join(trial, 'ack'), '', { flag: 'wx' });
    if (!(await waitFor(async () => await exists(path.join(trial, 'commit')) && !(await exists(marker)), 15000))) {
      throw new Error('Factory update did not commit.');
    }
  };
}

module.exports = { setup, clearOrphanMarker, startupTrial, updateFiles, eligibleRevision, eligibleRelease, verifyBootstrap, stage, updateSource, updateWait };
