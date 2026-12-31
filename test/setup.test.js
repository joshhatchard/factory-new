const test = require('node:test');
const assert = require('node:assert/strict');
const config = require('../src/main/config');
const { checkSetup, projectBranch } = require('../src/main/setup');

const result = (code = 0, stdout = '', stderr = '') => ({ code, stdout, stderr });
const missing = (bin) => result(127, '', `spawn ${bin} ENOENT`);

test('first-run setup reports missing tools without running auth commands', async () => {
  const status = await checkSetup(config.defaults(), async (bin, args) => {
    assert.deepEqual(args, ['--version']);
    return missing(bin);
  }, 'linux');
  assert.deepEqual(status, {
    git: 'missing', github: { status: 'missing' }, engines: { claude: 'missing', codex: 'missing' }, engine: null,
  });
});

test('the macOS Git shim does not launch the developer tools installer during detection', async () => {
  const status = await checkSetup(config.defaults(), async (bin) => {
    if (bin === '/usr/bin/which') return result(0, '/usr/bin/git\n');
    if (bin === '/usr/bin/xcode-select') return result(2, '', 'xcode-select: error: Unable to get active developer directory.');
    assert.notEqual(bin, 'git');
    return missing(bin);
  }, 'darwin');
  assert.equal(status.git, 'missing');
});

for (const [engine, args, alternate] of [
  ['claude', ['auth', 'status'], 'codex'],
  ['codex', ['login', 'status'], 'claude'],
]) {
  test(`first-run setup works with ${engine} alone after signing in`, async () => {
    const cfg = config.defaults();
    cfg.settings.defaultEngine = alternate;
    let signedIn = false;
    const exec = async (bin, command) => {
      if (bin === alternate) return missing(bin);
      if (command[0] === '--version') return result();
      if (bin === 'gh') return signedIn ? result(0, 'octocat\n') : result(4, '', 'Run gh auth login');
      assert.equal(bin, engine);
      assert.deepEqual(command, args);
      if (signedIn) return result(0, 'provider details');
      return engine === 'claude' ? result(1, '{"loggedIn":false}') : result(1, '', 'Not logged in\n');
    };
    assert.deepEqual(await checkSetup(cfg, exec, 'linux'), {
      git: 'ready', github: { status: 'login' }, engines: { [engine]: 'login', [alternate]: 'missing' }, engine: null,
    });
    signedIn = true;
    assert.deepEqual(await checkSetup(cfg, exec, 'linux'), {
      git: 'ready', github: { status: 'ready', login: 'octocat' }, engines: { [engine]: 'ready', [alternate]: 'missing' }, engine,
    });
    assert.equal(cfg.settings.defaultEngine, alternate);
  });
}

test('GitHub authorization and CLI check failures do not look like missing tools or logouts', async () => {
  const status = await checkSetup(config.defaults(), async (bin, args) => {
    if (args[0] === '--version') return result();
    if (bin === 'gh') return result(1, '', 'gh: SSO required (HTTP 403)');
    return result(1, '', 'Error checking login status: permission denied');
  }, 'linux');
  assert.deepEqual(status, {
    git: 'ready', github: { status: 'access' }, engines: { claude: 'error', codex: 'error' }, engine: null,
  });
});

test('installs with a registered app skip setup and do not probe providers', async () => {
  const cfg = config.normalize({ apps: [{ path: '/project', engine: 'custom' }], settings: { defaultEngine: 'custom' } });
  assert.equal(await checkSetup(cfg, () => assert.fail('setup should not run')), null);
  assert.equal(cfg.apps[0].engine, 'custom');
  assert.equal(cfg.settings.defaultEngine, 'custom');
});

test('guided project registration checks GitHub access, write permission and Issues', async () => {
  const exec = (r) => async (bin, args) => {
    assert.equal(bin, 'gh');
    assert.deepEqual(args, ['api', '--hostname', 'github.com', 'repos/octocat/project']);
    return r;
  };
  await assert.rejects(projectBranch(null, () => assert.fail('no GitHub origin')), /Git checkout/);
  await assert.rejects(projectBranch('octocat/project', exec(result(1, '', 'HTTP 401'))), /Sign in/);
  await assert.rejects(projectBranch('octocat/project', exec(result(1, '', 'HTTP 404'))), /cannot access/);
  await assert.rejects(projectBranch('octocat/project', exec(result(1, '', 'HTTP 403: API rate limit exceeded'))), /try again/);
  const info = { default_branch: 'trunk', permissions: { push: true }, has_issues: true };
  const lookup = (fields) => projectBranch('octocat/project', exec(result(0, JSON.stringify({ ...info, ...fields }))));
  await assert.rejects(lookup({ archived: true }), /archived/);
  await assert.rejects(lookup({ permissions: { push: false } }), /write access/);
  await assert.rejects(lookup({ has_issues: false }), /Enable Issues/);
  assert.equal(await lookup({}), 'trunk');
});
