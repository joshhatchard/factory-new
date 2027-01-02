const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fsSync = require('node:fs');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const errors = require('../src/main/errors');
const { setup, clearOrphanMarker, updateFiles } = require('../src/main/updater');
const { EXECUTABLE, STAMP, installedRevision } = require('../src/update/mac');

const installed = 'a'.repeat(40);
const revision = 'b'.repeat(40);
const home = os.homedir();

function quiet(t) {
  const lines = [];
  for (const level of ['log', 'warn', 'error']) t.mock.method(console, level, (...args) => lines.push(args.join(' ')));
  return lines;
}
const system = (code, file, syscall = 'open') => Object.assign(new Error(`${code}: ${syscall} '${file}'`), { code, path: file, syscall });

const CASES = [
  ['EPERM on a protected folder names it and the Privacy setting', system('EPERM', `${home}/Documents/app/file`), {}, 'urgent',
    /\(EPERM\).*blocked access to ~\/Documents\/app\..*Files & Folders → Factory and turn on Documents Folder/],
  ['EACCES in Applications names App Management', system('EACCES', '/Applications/.factory-update-x/Candidate.app'), {}, 'urgent',
    /\(EACCES\).*\/Applications\/\.factory-update-x\..*Privacy & Security → App Management/],
  ['EACCES elsewhere names Full Disk Access', system('EACCES', `${home}/work/file`), {}, 'urgent', /~\/work.*Full Disk Access/],
  ['ENOENT on an owned file says it is recreated', system('ENOENT', `${home}/data/marker.json`), { owned: true }, 'routine',
    /~\/data\/marker\.json is missing\. Factory recreates it/],
  ['ENOENT elsewhere says which file to restore', system('ENOENT', '/Applications/x/file'), {}, 'routine', /\/Applications\/x\/file is missing\. Restore that file/],
  ['a missing program is named', system('ENOENT', 'gh', 'spawn gh'), {}, 'urgent', /program gh was not found/],
  ['ENOSPC reports free space', system('ENOSPC', os.tmpdir(), 'write'), {}, 'urgent', /\(ENOSPC\).*disk is full \(\d+\.\d GB free\)/],
  ['EBUSY retries by itself', system('EBUSY', '/Applications/Factory.app', 'rename'), {}, 'routine', /another process is using \/Applications\/Factory\.app\. Factory retries automatically/],
  ['a network code', system('ECONNRESET', undefined, 'read'), { retries: true }, 'routine', /network or GitHub could not be reached\. Factory retries automatically/],
  ['a network failure seen only in child output', Object.assign(new Error('gh failed'), { stderr: 'Could not resolve host: api.github.com' }), {}, 'routine', /network or GitHub/],
  ['a bad sign-in behind a wrapper', new Error('GitHub update evidence is unavailable.', { cause: Object.assign(new Error('x'), { code: 1, stderr: 'HTTP 401: Bad credentials' }) }), {}, 'urgent',
    /\(exit 1\).*rejected the saved sign-in\. Run `gh auth login -h github\.com`/],
  ['refused access', new Error('GitHub PUT failed: HTTP 403'), {}, 'urgent', /refused access.*write access/],
  ['a rate limit', new Error('API rate limit exceeded (HTTP 403)'), {}, 'routine', /rate limit/],
  ['a timeout', Object.assign(new Error('Command failed'), { killed: true }), {}, 'routine', /took too long/],
  ['anything else keeps its own reason', new Error('Factory release bundle has the wrong architecture.'), {}, 'routine', /failed: Factory release bundle has the wrong architecture\./],
];

for (const [name, err, options, severity, expected] of CASES) {
  test(`error mapping: ${name}`, (t) => {
    quiet(t);
    const described = errors.report(err, { what: 'Copying the update', ...options });
    assert.match(described.message, /^Copying the update failed/);
    assert.match(described.message, expected);
    assert.equal(described.severity, severity);
    assert.ok(!described.message.includes(home), 'home folder is shortened');
  });
}

test('a surfaced error logs the code, syscall, path, step and stack, without secrets, and can be copied', (t) => {
  const lines = quiet(t);
  const err = system('EPERM', `${home}/Library/thing`, 'rename');
  err.stderr = 'Authorization: Bearer abcdefghijklmnopqrstuvwxyz and ghp_0123456789abcdef';
  const { message } = errors.report(err, { what: 'Saving the update result', step: 'stage' });
  const log = lines.join('\n');
  for (const part of [/Time: \d{4}-\d\d-\d\dT/, /Step: stage/, /Code: EPERM/, /Syscall: rename/, /Path: ~\/Library\/thing/, /at .*errors\.test\.js/]) assert.match(log, part);
  assert.doesNotMatch(log, /abcdefghij|0123456789abcdef/);
  assert.ok(!log.includes(home));
  assert.match(errors.detailsFor(`Update failed. ${message}`), /Syscall: rename/);
  assert.match(errors.detailsFor('something never reported'), /something never reported/);
  errors.report(err, { what: 'Saving the update result', step: 'stage' });
  assert.equal(lines.length, 1, 'a repeat inside ten minutes is not logged again');
});

test('errors sent to a window are explained when raw and left alone when already written', (t) => {
  quiet(t);
  const raw = errors.surface(new Error('git push: fatal: Authentication failed'), 'Factory action tickets:edit');
  assert.match(raw.message, /tickets:edit failed: GitHub rejected the saved sign-in/);
  assert.match(errors.detailsFor(raw.message), /Authentication failed/);
  for (const own of ['Write a comment first', 'Waiting for the GitHub rate limit to reset.']) assert.equal(errors.surface(new Error(own), 'x').message, own);
});

async function updater(t, { source, dataDir, options = {} } = {}) {
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'factory-errors-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const destination = path.join(root, 'Factory.app');
  const ctx = {
    app: { isPackaged: true, quit: () => assert.fail('must not quit') }, dataDir: dataDir || root,
    getConfig: () => ({ settings: { selfUpdate: true } }), isQuitting: () => false, broadcast: () => {},
    updateRunnersActive: () => true, updateRunningApps: () => ['Notes'], updateIdle: () => true, setUpdateHold: () => {},
  };
  const made = setup(ctx, { route: 'local', destination, platform: 'darwin', execPath: path.join(destination, EXECUTABLE), source, ...options });
  return { root, destination, ctx, run: async () => { await made.onSettings('selfUpdate'); return made.state().updater; } };
}
const current = { installed: async () => installed, find: async () => null };

for (const code of ['ENOENT', 'EBUSY']) {
  test(`the updater clears its workspace and retries once after ${code}, showing nothing`, async (t) => {
    quiet(t);
    const workspaces = [];
    const f = await updater(t, { source: {
      installed: async () => installed, find: async () => ({ revision }),
      async stage({ workspace }) {
        workspaces.push(workspace);
        if (workspaces.length === 1) throw system(code, path.join(workspace, 'Candidate.app'));
        await fs.mkdir(path.join(workspace, 'Candidate.app'));
        return {};
      },
    } });
    const state = await f.run();
    assert.equal(workspaces.length, 2);
    assert.equal(state.error, false);
    assert.equal(state.health.phase, 'staged');
    await assert.rejects(fs.stat(workspaces[0]), { code: 'ENOENT' });
  });
}

test('an error that survives the retry says what was tried', async (t) => {
  const lines = quiet(t);
  let calls = 0;
  const f = await updater(t, { source: { installed: async () => installed, find: async () => { calls++; throw system('ECONNRESET', undefined, 'read'); } } });
  const state = await f.run();
  assert.equal(calls, 2);
  assert.match(state.message, /^Checking for a Factory update failed \(ECONNRESET\): .*Factory cleared leftover update files and retried once\./);
  assert.equal(state.severity, 'routine');
  assert.match(lines.join('\n'), /Step: check[\s\S]*Syscall: read/);
  assert.match(errors.detailsFor(state.message), /Code: ECONNRESET[\s\S]*Syscall: read[\s\S]*at .*errors\.test\.js/, 'Copy details keeps the code and stack');
});

test('a missing file outside Factory’s own is named and not retried', async (t) => {
  quiet(t);
  let calls = 0;
  const f = await updater(t, { source: { installed: async () => { calls++; throw system('ENOENT', '/elsewhere/Info.plist'); }, find: current.find } });
  const { message } = await f.run();
  assert.equal(calls, 1);
  assert.match(message, /Reading the installed Factory version failed \(ENOENT\): \/elsewhere\/Info\.plist is missing/);
  assert.doesNotMatch(message, /could not access its files/);
});

test('a bundle without a build stamp explains itself, or uses the commit sealed in the app', async (t) => {
  quiet(t);
  const f = await updater(t, { source: { installed: (bundle) => installedRevision(bundle, null), find: current.find } });
  await fs.mkdir(path.join(f.destination, path.dirname(STAMP)), { recursive: true });
  const { message } = await f.run();
  assert.match(message, /no build stamp \(.*factory-build-commit\).*self-update-bootstrap/);
  assert.equal(await installedRevision(f.destination, revision), revision);
  await assert.rejects(fs.stat(path.join(f.destination, STAMP)), { code: 'ENOENT' }, 'the signed bundle is never written');
});

test('stale handoff markers and leftover folders are cleared, and saved apps are kept', async (t) => {
  quiet(t);
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'factory-sweep-test-'));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const f = await updater(t, { source: current, options: { tempDir: temp } });
  const dir = async (...parts) => { const made = path.join(...parts); await fs.mkdir(made, { recursive: true }); return made; };
  const leftover = await dir(f.root, '.factory-update-old', 'Candidate.app');
  const previous = await dir(f.root, '.factory-update-kept', 'Previous.app');
  const oldBuild = await dir(temp, 'factory-build-old');
  await fs.utimes(oldBuild, new Date(0), new Date(0));
  const newBuild = await dir(temp, 'factory-build-new');
  const { marker } = updateFiles(f.root);
  await fs.writeFile(marker, JSON.stringify({ workspace: path.join(f.root, '.factory-update-gone'), pid: 999999999 }));
  const state = await f.run();
  assert.equal(state.message, 'Factory is up to date.');
  await assert.rejects(fs.stat(marker), { code: 'ENOENT' });
  await assert.rejects(fs.stat(path.dirname(leftover)), { code: 'ENOENT' });
  await assert.rejects(fs.stat(oldBuild), { code: 'ENOENT' });
  await fs.stat(previous);
  await fs.stat(newBuild);
});

test('an orphaned marker cannot stop Factory starting, but a live handoff is left alone', async (t) => {
  quiet(t);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'factory-marker-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const marker = path.join(root, 'marker.json');
  await fs.writeFile(marker, JSON.stringify({ workspace: root }));
  assert.equal(clearOrphanMarker(marker), false);
  await fs.writeFile(marker, JSON.stringify({ workspace: path.join(root, 'gone') }));
  assert.equal(clearOrphanMarker(marker), true);
  assert.equal(fsSync.existsSync(marker), false);
});

// Plain Node cannot show this: only Electron's fs treats app.asar as a folder.
const electron = (() => { try { const file = require('electron'); return fsSync.existsSync(file) ? file : null; } catch { return null; } })();
test('under Electron the updater can delete a leftover bundle holding app.asar', { skip: !electron && 'Electron is not installed' }, async (t) => {
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'factory-asar-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const resources = path.join(root, '.factory-update-old', 'Candidate.app', 'Contents', 'Resources');
  await fs.mkdir(resources, { recursive: true });
  // An empty but valid asar archive.
  const header = Buffer.from('{"files":{}}');
  const size = Buffer.alloc(16);
  [4, header.length + 8, header.length + 4, header.length].forEach((value, i) => size.writeUInt32LE(value, i * 4));
  await fs.writeFile(path.join(resources, 'app.asar'), Buffer.concat([size, header]));
  const script = `
    const { setup } = require(${JSON.stringify(require.resolve('../src/main/updater'))});
    const root = ${JSON.stringify(root)};
    const destination = root + '/Factory.app';
    const updater = setup({ app: { isPackaged: true }, dataDir: root, getConfig: () => ({ settings: { selfUpdate: true } }),
      isQuitting: () => false, broadcast: () => {} },
    { route: 'local', destination, platform: 'darwin', execPath: destination + '/' + ${JSON.stringify(EXECUTABLE)},
      source: { installed: async () => '${installed}', find: async () => null } });
    updater.onSettings('selfUpdate');`;
  execFileSync(electron, ['-e', script], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: 'ignore', timeout: 60000 });
  assert.equal(fsSync.existsSync(path.join(root, '.factory-update-old')), false);
});

test('no message shown to a person only says to check the guide', () => {
  const files = ['src/main', 'src/update', 'ui/lib', 'ui/views', 'ui/components'].flatMap((dir) => fsSync.readdirSync(path.join(__dirname, '..', dir), { recursive: true })
    .filter((name) => /\.(js|tsx?)$/.test(name)).map((name) => path.join(__dirname, '..', dir, name)));
  for (const file of files) {
    const source = fsSync.readFileSync(file, 'utf8');
    assert.doesNotMatch(source, /(see|check)[^'"`\n]{0,40}\bguide\b/i, path.basename(file));
    assert.doesNotMatch(source, /could not access its files|Something went wrong/i, path.basename(file));
  }
});
