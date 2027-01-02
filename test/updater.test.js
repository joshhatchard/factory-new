const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { EventEmitter, once } = require('node:events');
const { eligibleRevision, eligibleRelease, stage, setup, updateFiles, updateSource } = require('../src/main/updater');
const { STAMP, EXECUTABLE, verifyReleasePair } = require('../src/update/mac');
const { UPDATE_DISTRIBUTION, releaseTag, releaseAsset } = require('../src/product');
const { swap } = require('../src/update/transaction');

const installed = 'a'.repeat(40);
const revision = 'b'.repeat(40);
const repo = { full_name: 'joshhatchard/factory-new' };

function evidence(run = {}, job = {}, comparison = {}) {
  const responses = [
    ['git/ref/heads/main', { ref: 'refs/heads/main', object: { type: 'commit', sha: revision } }],
    [`compare/${installed}...${revision}?per_page=1`, { status: 'ahead', merge_base_commit: { sha: installed }, ...comparison }],
    [`actions/workflows/ci.yml/runs?branch=main&event=push&head_sha=${revision}&per_page=1`, {
      workflow_runs: [{
        id: 10, run_attempt: 2, path: '.github/workflows/ci.yml', head_sha: revision, head_branch: 'main',
        event: 'push', repository: repo, head_repository: repo, status: 'completed', conclusion: 'success', ...run,
      }],
    }],
    ['actions/runs/10/attempts/2/jobs?per_page=100', {
      total_count: 1, jobs: [{ name: 'test', head_sha: revision, status: 'completed', conclusion: 'success', ...job }],
    }],
  ];
  return async (endpoint) => {
    const [suffix, response] = responses.shift();
    assert.equal(endpoint, `repos/${repo.full_name}/${suffix}`);
    return response;
  };
}

test('requires the canonical main push workflow and exact successful test job', async () => {
  assert.equal(await eligibleRevision(installed, evidence()), revision);
  for (const run of [
    { event: 'pull_request' }, { head_sha: installed }, { status: 'queued' }, { conclusion: 'failure' },
    { head_repository: { full_name: 'fork/factory-new' } }, { path: '.github/workflows/unrelated.yml' },
  ]) await assert.rejects(eligibleRevision(installed, evidence(run)), /successful CI push/);
  for (const job of [{ conclusion: 'skipped' }, { name: 'other' }, { head_sha: installed }]) {
    await assert.rejects(eligibleRevision(installed, evidence({}, job)), /required CI test job/);
  }
  await assert.rejects(eligibleRevision(installed, evidence({}, {}, { status: 'diverged' })), /ancestor/);
  await assert.rejects(eligibleRevision(installed, async () => { throw new Error('offline'); }), /offline/);
});

function release(version, options = {}, asset = {}) {
  const tag = releaseTag(version);
  const name = releaseAsset(version);
  return {
    draft: false, prerelease: false, tag_name: tag,
    assets: [{
      id: 10, size: 1024, state: 'uploaded', name,
      browser_download_url: `https://github.com/${repo.full_name}/releases/download/${tag}/${name}`, ...asset,
    }],
    ...options,
  };
}

test('release discovery selects the newest newer stable v1 release with a canonical arm64 download', async () => {
  const ignored = [
    release('9.0.0', { draft: true }),
    release('9.0.0', { prerelease: true }),
    release('9.0.0', { tag_name: 'mac-stable-v2-9.0.0' }),
    release('9.0.0', { tag_name: 'mac-internal-v1-9.0.0' }),
    release('9.0.0', { tag_name: 'mac-stable-v1-9.0.0-rc.1' }),
    release('9.0.0', {}, { name: 'Factory-mac-stable-v1-9.0.0-x64.zip' }),
    release('9.0.0', {}, { name: 'UPDATE-FIXTURE-UNSIGNED-Factory-mac-stable-v1-9.0.0-arm64.zip' }),
    release('9.0.0', {}, { browser_download_url: 'https://github.com/someone/factory-new/releases/download/mac-stable-v1-9.0.0/Factory-mac-stable-v1-9.0.0-arm64.zip' }),
    release('1.2.0'), release('1.1.9'),
  ];
  assert.equal(await eligibleRelease('1.2.0', async () => ignored), null);
  const next = await eligibleRelease('1.2.0', async (page) => {
    if (page === 1) return Array(100).fill(ignored[0]);
    assert.equal(page, 2);
    return [release('1.10.0'), ...ignored, release('1.3.0')];
  });
  assert.equal(next.version, '1.10.0');
  assert.equal(next.url, release('1.10.0').assets[0].browser_download_url);
});

async function releaseFixture(t) {
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'factory-release-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const distribution = { ...UPDATE_DISTRIBUTION, teamId: 'EXAMPLE123' };
  const team = distribution.teamId;
  async function bundle(directory, version, metadata = {}, cpu = 0x0100000c) {
    await fs.mkdir(path.join(directory, 'Contents/MacOS'), { recursive: true });
    const header = Buffer.alloc(8);
    header.writeUInt32LE(0xfeedfacf);
    header.writeUInt32LE(cpu, 4);
    await fs.writeFile(path.join(directory, EXECUTABLE), header);
    await fs.writeFile(path.join(directory, 'Contents/Info.plist'), JSON.stringify({
      CFBundleIdentifier: distribution.appId, CFBundleExecutable: 'Factory',
      CFBundleVersion: version, CFBundleShortVersionString: version,
      FactoryReleaseTag: releaseTag(version), FactoryReleaseRepository: distribution.repo,
      publisher: team, ...metadata,
    }));
  }
  const run = async (file, args) => {
    if (file.endsWith('/plutil')) {
      const info = JSON.parse(await fs.readFile(args.at(-1), 'utf8'));
      return info[args[1]];
    }
    if (file.endsWith('/codesign')) {
      const requirement = args[args.indexOf('-R') + 1];
      assert.match(requirement, /anchor apple generic and identifier "com\.joshhatchard\.factory"/);
      assert.match(requirement, /certificate 1\[field\.1\.2\.840\.113635\.100\.6\.2\.6\] exists/);
      assert.match(requirement, /certificate leaf\[field\.1\.2\.840\.113635\.100\.6\.1\.13\] exists/);
      assert.match(requirement, /certificate leaf\[subject\.OU\] = "EXAMPLE123"/);
      assert.ok(args.includes('--deep') && args.includes('--strict'));
      const info = JSON.parse(await fs.readFile(path.join(args.at(-1), 'Contents/Info.plist'), 'utf8'));
      if (info.publisher !== team || info.tampered) throw new Error('invalid fixture signature');
    } else {
      assert.equal(file, '/usr/sbin/spctl');
      assert.ok(args.includes('--assess'));
    }
  };
  return { root, bundle, verify: (old, next, current, target) => verifyReleasePair(old, next, current, target, { distribution, run }) };
}

test('release verification rejects a fork copying official metadata, unsigned and tampered code, and incompatible bundles', async (t) => {
  const { root, bundle, verify } = await releaseFixture(t);
  const current = path.join(root, 'Factory.app');
  const candidate = path.join(root, 'Candidate.app');
  await bundle(current, '1.2.0');
  await bundle(candidate, '1.2.1');
  await verify(current, candidate, '1.2.0', '1.2.1');
  await assert.rejects(verify(current, candidate, '1.2.0', '1.1.0'), /must be newer/);
  await assert.rejects(verify(current, candidate, '1.2.0', '1.2.2'), /CFBundleShortVersionString/);
  for (const info of [{ publisher: 'FORKTEAM12' }, { publisher: null }, { tampered: true }]) {
    await bundle(candidate, '1.2.1', info);
    await assert.rejects(verify(current, candidate, '1.2.0', '1.2.1'), /invalid fixture signature/);
  }
  await bundle(candidate, '1.2.1', { FactoryReleaseTag: 'mac-internal-v1-1.2.1' });
  await assert.rejects(verify(current, candidate, '1.2.0', '1.2.1'), /FactoryReleaseTag/);
  await bundle(candidate, '1.2.1', { FactoryReleaseRepository: 'someone/factory-new' });
  await assert.rejects(verify(current, candidate, '1.2.0', '1.2.1'), /FactoryReleaseRepository/);
  await bundle(candidate, '1.2.1', {}, 0x01000007);
  await assert.rejects(verify(current, candidate, '1.2.0', '1.2.1'), /wrong architecture/);
  await bundle(candidate, '1.2.1');
  await bundle(current, '1.2.0', { publisher: 'FORKTEAM12' });
  await assert.rejects(verify(current, candidate, '1.2.0', '1.2.1'), /invalid fixture signature/);
});

for (const tampered of [false, true]) {
  test(`release handoff rechecks the bundle and preserves the installed app on ${tampered ? 'tampering' : 'failed launch'}`, async (t) => {
    const { root, bundle, verify } = await releaseFixture(t);
    const destination = path.join(root, 'Factory.app');
    const workspace = path.join(root, 'workspace');
    const candidate = path.join(workspace, 'Candidate.app');
    await bundle(destination, '1.2.0');
    await bundle(candidate, '1.2.1');
    await verify(destination, candidate, '1.2.0', '1.2.1');
    if (tampered) await bundle(candidate, '1.2.1', { tampered: true });
    let launched = false;
    const result = await swap({
      destination, workspace, revision: '1.2.1',
      verify: (old, next, target) => verify(old, next, '1.2.0', target),
      launch: async () => { launched = true; throw new Error('fixture launch failed'); },
    });
    assert.equal(launched, !tampered);
    assert.equal(result.blocked, true);
    assert.match(result.detail, tampered ? /invalid fixture signature/ : /fixture launch failed/);
    const restored = JSON.parse(await fs.readFile(path.join(destination, 'Contents/Info.plist'), 'utf8'));
    assert.equal(restored.CFBundleVersion, '1.2.0');
  });
}

for (const route of ['local', 'release']) {
  test(`${route} updater waits for managed apps and drains Factory jobs before handoff`, async (t) => {
    const { root } = await releaseFixture(t);
    const destination = path.join(root, 'Factory.app');
    const app = new EventEmitter();
    app.isPackaged = true;
    const current = route === 'local' ? installed : '1.2.0';
    const next = route === 'local' ? revision : '1.2.1';
    if (route === 'local') {
      await fs.mkdir(path.dirname(path.join(destination, STAMP)), { recursive: true });
      await fs.writeFile(path.join(destination, STAMP), current);
    }
    let runners = true;
    let idle = false;
    let staged = false;
    let held = false;
    let quit = false;
    let handoffs = 0;
    app.quit = () => { quit = true; };
    const ctx = {
      app, dataDir: root, getConfig: () => ({ settings: { selfUpdate: true } }), isQuitting: () => false,
      updateRunnersActive: () => runners, updateRunningApps: () => runners ? ['Notes'] : [],
      updateRunningAppIds: () => runners ? ['notes'] : [],
      updateIdle: () => idle, setUpdateHold: (value) => { held = value; }, broadcast: () => {},
    };
    const source = updateSource(route, {
      findRevision: async (value) => { assert.equal(value, current); return next; },
      stageLocal: async ({ workspace }) => {
        staged = true;
        await fs.mkdir(path.join(workspace, 'Candidate.app'));
        return Buffer.from('local cert');
      },
      readVersion: async () => current,
      verifyBundle: async (_destination, version) => { assert.equal(version, current); },
      findRelease: async (value) => { assert.equal(value, current); return { version: next, id: 55 }; },
      download: async (_release, archive) => fs.writeFile(archive, ''),
      unpack: async (_archive, dir) => {
        const candidate = path.join(dir, 'Factory.app');
        await fs.mkdir(candidate, { recursive: true });
        return candidate;
      },
      verifyRelease: async (_destination, _candidate, previous, version) => {
        assert.equal(previous, current);
        assert.equal(version, next);
        staged = true;
      },
    });
    const updater = setup(ctx, {
      route, source, destination, platform: 'darwin', arch: 'arm64', execPath: path.join(destination, EXECUTABLE),
      spawnHelper: (_file, [, workspace, , target]) => {
        handoffs++;
        assert.equal(target, next);
        void fs.writeFile(path.join(workspace, 'ready'), '');
        return Object.assign(new EventEmitter(), { unref() {} });
      },
    });
    // Staging happens while the app runs; only the swap waits.
    await updater.onSettings('selfUpdate');
    assert.equal(staged, true);
    assert.equal(handoffs, 0);
    assert.equal(held, false);
    assert.equal(updater.state().updater.health.phase, 'staged');
    assert.ok(updater.state().updater.health.stagedAt);
    assert.match(updater.state().updater.wait.headline, /Notes/);
    assert.match(updater.state().updater.wait.detail, /stop, or the next time Factory relaunches/);
    assert.equal(updater.whenIdle(), undefined);
    staged = false;
    assert.deepEqual(updater.state().updater.health.managedAppIds, ['notes']);
    assert.equal(updater.state().updater.health.installed, current);
    runners = false;
    const heldReady = new Promise((resolve) => {
      ctx.broadcast = () => { if (held) resolve(); };
    });
    const poll = updater.onSettings('selfUpdate');
    await heldReady;
    assert.equal(staged, false, 'the staged candidate is reused');
    assert.equal(handoffs, 0);
    assert.match(updater.state().updater.wait.headline, /jobs to finish/);
    assert.equal(updater.state().updater.health.phase, 'staged');
    assert.equal(updater.state().updater.health.failure, null);
    assert.equal(updater.state().updater.health.installed, current);
    idle = true;
    await poll;
    assert.equal(quit, true);
    assert.equal(handoffs, 1);
    const marker = JSON.parse(await fs.readFile(updateFiles(root).marker, 'utf8'));
    assert.equal(marker.mode, route);
    assert.equal(marker.installed, current);
    assert.equal(marker.revision, next);
    assert.equal(marker.certificate, route === 'local' ? Buffer.from('local cert').toString('base64') : undefined);
  });
}

for (const outcome of ['acknowledge', 'timeout', 'commit failure', 'invalid signature']) {
  test(`isolated update integration: ${outcome}`, async (t) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'factory-update-test-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const workspace = path.join(root, 'stage');
    const destination = path.join(root, 'Factory.app');
    const built = path.join(root, 'Built.app');
    const dataFile = path.join(root, 'data.json');
    for (const bundle of [destination, built]) await fs.mkdir(path.dirname(path.join(bundle, STAMP)), { recursive: true });
    await fs.mkdir(workspace);
    await fs.writeFile(path.join(destination, STAMP), installed);
    await fs.writeFile(dataFile, 'preserved');
    const cert = Buffer.from('fixture certificate');
    const verify = async (_old, candidate, sha) => {
      assert.equal((await fs.readFile(path.join(candidate, STAMP), 'utf8')).trim(), sha);
      assert.equal(await fs.readFile(path.join(candidate, 'fixture-signature'), 'utf8'), cert.toString());
    };
    await stage({
      revision, root, workspace, destination,
      buildBundle: async (sha) => { assert.equal(sha, revision); return built; },
      copy: (from, to) => fs.cp(from, to, { recursive: true }),
      readCertificate: async () => cert,
      signBundle: async (candidate, identity) => {
        assert.match(identity, /^[A-F0-9]{40}$/);
        await fs.writeFile(path.join(candidate, 'fixture-signature'), cert);
      },
      verify,
    });
    assert.equal(await fs.readFile(path.join(destination, STAMP), 'utf8'), installed);
    if (outcome === 'invalid signature') await fs.rm(path.join(workspace, 'Candidate.app', 'fixture-signature'));
    let launched = false;
    const result = await swap({
      workspace, destination, revision, verify, ackMs: outcome === 'timeout' ? 300 : 5000,
      commit: async () => { if (outcome === 'commit failure') throw new Error('fixture receipt failure'); },
      launch: async (bundle, handoff) => {
        launched = true;
        assert.equal(bundle, destination);
        const child = spawn(process.execPath, ['-e', `
          const fs = require('node:fs');
          if (fs.readFileSync(process.argv[1], 'utf8').trim() !== process.argv[2]) process.exit(3);
          if (process.argv[3] !== 'timeout') fs.writeFileSync(process.argv[4], '');
          setInterval(() => {}, 1000);
        `, path.join(bundle, STAMP), revision, outcome, path.join(handoff, 'ack')], { stdio: 'ignore' });
        const exited = once(child, 'exit');
        t.after(async () => { child.kill(); await exited; });
        return {
          alive: () => child.exitCode === null && child.signalCode === null,
          stop: async () => { child.kill(); await exited; },
          release: () => {},
        };
      },
    });
    assert.equal(launched, outcome !== 'invalid signature');
    assert.equal(await fs.readFile(dataFile, 'utf8'), 'preserved');
    if (outcome === 'acknowledge') {
      assert.equal((await fs.readFile(path.join(destination, STAMP), 'utf8')).trim(), revision);
      assert.equal(await fs.readFile(path.join(result.backup, STAMP), 'utf8'), installed);
    } else {
      assert.equal(result.blocked, true);
      assert.equal(await fs.readFile(path.join(destination, STAMP), 'utf8'), installed);
    }
  });
}

test('managed app waits clear as apps stop, then the update proceeds automatically', () => {
  const { updateWait } = require('../src/main/updater');
  assert.match(updateWait('available', ['Notes', 'Timer'], true).headline, /Notes, Timer/);
  assert.match(updateWait('available', ['Notes'], true).detail, /Stop the running managed apps/);
  assert.match(updateWait('available', [], true).detail, /checks again automatically/);
  assert.match(updateWait('staged', [], false).headline, /jobs to finish/);
  assert.match(updateWait('staged', [], true).headline, /preparing to install/);
  assert.equal(updateWait(null, [], true), null);
});

test('updater records bounded failure evidence from the failed operation', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'factory-update-evidence-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const destination = path.join(root, 'Factory.app');
  const updater = setup({
    app: { isPackaged: true }, dataDir: root, getConfig: () => ({ settings: { selfUpdate: true } }),
    isQuitting: () => false, broadcast: () => {},
  }, {
    route: 'release', platform: 'darwin', arch: 'arm64', destination, execPath: path.join(destination, EXECUTABLE),
    source: {
      checking: 'Checking', installed: async () => '1.2.3',
      find: async () => { throw new Error('Private path /Users/alice and token abc'); },
    },
  });
  await updater.onSettings('selfUpdate');
  const { health } = updater.state().updater;
  assert.equal(health.phase, 'failed');
  assert.equal(health.installed, '1.2.3');
  assert.equal(health.checkedAt, null);
  assert.deepEqual(health.failure, { step: 'check', code: 'step-failed', at: health.failure.at });
  assert.ok(Number.isSafeInteger(health.failure.at));
  assert.doesNotMatch(JSON.stringify(health), /alice|abc/);
});

// #62, 2027-01-02: polling /Applications/Factory.app on this Mac
// returned local / installed-build / step-failed / unknown-revision.
// Contents/Resources existed, but factory-build-commit returned ENOENT.
test('Factory regression 1: an unstamped local install needs bootstrap before checking for updates', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'factory-bootstrap-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const destination = path.join(root, 'Factory.app');
  const stamp = path.join(destination, STAMP);
  await fs.mkdir(path.dirname(stamp), { recursive: true });
  const ctx = {
    app: { isPackaged: true }, dataDir: root, getConfig: () => ({ settings: { selfUpdate: true } }),
    isQuitting: () => false, broadcast: () => {},
  };
  const seen = [];
  const source = updateSource('local', { findRevision: async (sha) => { seen.push(sha); return null; } });
  const updater = setup(ctx, { route: 'local', platform: 'darwin', destination, execPath: path.join(destination, EXECUTABLE), source });
  await updater.onSettings('selfUpdate');
  const { health, message } = updater.state().updater;
  assert.equal(health.phase, 'bootstrap-required');
  assert.equal(health.failure, null);
  assert.match(message, /signed bootstrap/);
  assert.deepEqual(seen, []);
  await fs.writeFile(stamp, installed);
  await updater.onSettings('selfUpdate');
  assert.deepEqual(seen, [installed]);
  assert.equal(updater.state().updater.health.phase, 'current');
});

test('an unreadable installed build records its route and cause', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'factory-update-cause-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const destination = path.join(root, 'Factory.app');
  const ctx = {
    app: { isPackaged: true }, dataDir: root, getConfig: () => ({ settings: { selfUpdate: true } }),
    isQuitting: () => false, broadcast: () => {},
  };
  const failureFrom = async (source) => {
    const updater = setup(ctx, { route: 'local', platform: 'darwin', destination, execPath: path.join(destination, EXECUTABLE), source });
    await updater.onSettings('selfUpdate');
    const { at, ...failure } = updater.state().updater.health.failure;
    return failure;
  };
  await fs.mkdir(path.dirname(path.join(destination, STAMP)), { recursive: true });
  await fs.writeFile(path.join(destination, STAMP), 'invalid');
  const expected = { step: 'installed-build', code: 'step-failed', route: 'local' };
  assert.deepEqual(await failureFrom(updateSource('local')), { ...expected, cause: 'unknown-revision' });
  assert.deepEqual(await failureFrom({
    installed: async () => { throw Object.assign(new Error('/Users/alice'), { code: 'EACCES' }); },
  }), { ...expected, cause: 'EACCES' });
});

test('a missing build stamp asks for the signed bootstrap', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'factory-update-stamp-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const { updateSource } = require('../src/main/updater');
  await assert.rejects(updateSource('local').installed(path.join(root, 'Factory.app')),
    { message: 'Installed revision is unknown. Run the signed bootstrap.' });
});

test('local staging distinguishes a partial copy, a missing stamp directory and signing failure', async (t) => {
  const { root } = await releaseFixture(t);
  const workspace = path.join(root, 'stage');
  const candidate = path.join(workspace, 'Candidate.app');
  await fs.mkdir(workspace);
  const options = {
    revision, root, workspace, destination: path.join(root, 'Factory.app'),
    buildBundle: async () => path.join(root, 'Built.app'),
    readCertificate: async () => Buffer.from('fixture certificate'),
    verify: async () => assert.fail('invalid candidate must never be verified or handed off'),
  };
  await assert.rejects(stage({
    ...options,
    copy: async () => {
      await fs.mkdir(candidate);
      throw Object.assign(new Error('/private/sensitive/path'), { code: 'ENOSPC' });
    },
  }), { message: 'Copy candidate bundle failed (ENOSPC).' });
  await assert.rejects(stage({
    ...options, copy: async () => {},
  }), { message: 'Write candidate build stamp failed (ENOENT).' });
  await assert.rejects(stage({
    ...options,
    copy: () => fs.mkdir(path.dirname(path.join(candidate, STAMP)), { recursive: true }),
    signBundle: async () => { throw Object.assign(new Error('private signing output'), { code: 1 }); },
  }), { message: 'Sign candidate bundle failed (exit 1).' });
});

test('staging failures are bounded per revision across updater restarts', async (t) => {
  const { root } = await releaseFixture(t);
  const destination = path.join(root, 'Factory.app');
  let attempts = 0;
  let next = revision;
  const ctx = {
    app: { isPackaged: true, quit: () => assert.fail('must not quit') },
    dataDir: root, getConfig: () => ({ settings: { selfUpdate: true } }),
    isQuitting: () => false, updateRunnersActive: () => false, broadcast: () => {},
  };
  const options = {
    route: 'local', destination, platform: 'darwin', execPath: path.join(destination, EXECUTABLE),
    source: {
      installed: async () => installed, find: async () => ({ revision: next }),
      async stage({ workspace }) {
        attempts++;
        await fs.mkdir(path.join(workspace, 'Candidate.app'));
        throw new Error('Copy candidate bundle failed (ENOSPC).');
      },
    },
  };
  for (let poll = 0; poll < 5; poll++) {
    const updater = setup(ctx, options);
    await updater.onSettings('selfUpdate');
    assert.match(updater.state().updater.message, /Copy candidate bundle failed \(ENOSPC\)/);
  }
  assert.equal(attempts, 3);
  assert.equal((await fs.readdir(root)).some((name) => name.startsWith('.factory-update-')), false);
  next = 'c'.repeat(40);
  await setup(ctx, options).onSettings('selfUpdate');
  assert.equal(attempts, 4);
});

function stagingFixture(root, overrides = {}) {
  const destination = path.join(root, 'Factory.app');
  const state = { stages: 0, handoffs: 0, runners: true, idle: true, next: revision, quit: false, quitting: false };
  const ctx = {
    app: { isPackaged: true, quit: () => { state.quit = true; } }, dataDir: root,
    getConfig: () => ({ settings: { selfUpdate: true } }), isQuitting: () => state.quitting,
    updateRunnersActive: () => state.runners, updateRunningApps: () => (state.runners ? ['Notes'] : []),
    updateIdle: () => state.idle, setUpdateHold: () => {}, broadcast: () => {},
  };
  const options = {
    route: 'local', destination, platform: 'darwin', execPath: path.join(destination, EXECUTABLE),
    source: {
      installed: async () => installed, find: async () => (state.next ? { revision: state.next } : null),
      async stage({ workspace }) { state.stages++; await fs.mkdir(path.join(workspace, 'Candidate.app')); return {}; },
    },
    spawnHelper: (_file, [, workspace]) => {
      state.handoffs++;
      void fs.writeFile(path.join(workspace, 'ready'), '');
      return Object.assign(new EventEmitter(), { unref() {} });
    },
    ...overrides,
  };
  const workspaces = async () => (await fs.readdir(root)).filter((name) => name.startsWith('.factory-update-'));
  return { state, ctx, options, workspaces };
}

test('a staged update survives a relaunch and is installed without staging again', async (t) => {
  const { root } = await releaseFixture(t);
  const f = stagingFixture(root);
  await setup(f.ctx, f.options).onSettings('selfUpdate');
  assert.deepEqual([f.state.stages, f.state.handoffs], [1, 0]);
  // Factory relaunches with managed apps stopped.
  f.state.runners = false;
  await setup(f.ctx, f.options).onSettings('selfUpdate');
  assert.deepEqual([f.state.stages, f.state.handoffs, f.state.quit], [1, 1, true]);
  assert.equal((await fs.readdir(root)).includes('factory-update-staged.json'), false);
});

test('a staged update swaps at the next idle moment', async (t) => {
  const { root } = await releaseFixture(t);
  const f = stagingFixture(root);
  const updater = setup(f.ctx, f.options);
  await updater.onSettings('selfUpdate');
  f.state.runners = false;
  f.state.idle = false;
  assert.equal(updater.whenIdle(), undefined);
  f.state.idle = true;
  await updater.whenIdle();
  assert.deepEqual([f.state.stages, f.state.handoffs], [1, 1]);
});

test('a newer or withdrawn revision replaces the staged candidate', async (t) => {
  const { root } = await releaseFixture(t);
  const f = stagingFixture(root);
  await setup(f.ctx, f.options).onSettings('selfUpdate');
  const [first] = await f.workspaces();
  f.state.next = 'c'.repeat(40);
  await setup(f.ctx, f.options).onSettings('selfUpdate');
  const second = await f.workspaces();
  assert.equal(second.length, 1);
  assert.notEqual(second[0], first);
  assert.equal(f.state.stages, 2);
  f.state.next = null;
  await setup(f.ctx, f.options).onSettings('selfUpdate');
  assert.deepEqual(await f.workspaces(), []);
});
