const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { AppManager } = require('../src/main/appManager');

class FakeRunner extends EventEmitter {
  constructor(app) { super(); this.app = app; this.status = 'stopped'; this.restarts = 0; this.logs = []; }
  log(line) { this.logs.push(line); }
  start() { this.status = 'running'; }
  async stop() { this.status = 'stopped'; }
  async restart() { this.restarts++; this.status = 'running'; }
}

function setup(result, installCode = 0) {
  const cfg = { apps: [{ id: 'a', name: 'A', path: '/a', branch: 'main', autoPull: true }], settings: { pollSeconds: 60 } };
  const installs = [];
  const m = new AppManager({
    getConfig: () => cfg,
    makeRunner: (app) => new FakeRunner(app),
    checkForUpdate: async () => result,
    runInstall: async (app) => { installs.push(app.id); return { code: installCode }; },
  });
  return { m, installs };
}

test('restarts a running app after main moves', async () => {
  const { m, installs } = setup({ status: 'updated', changed: ['a.js'], needsInstall: false });
  m.start('a');
  await m.check('a');
  assert.equal(m.runner('a').restarts, 1);
  assert.deepEqual(installs, []);
  assert.equal(m.checks.a.status, 'updated');
});

test('runs npm install first when dependencies changed', async () => {
  const { m, installs } = setup({ status: 'updated', changed: ['package.json'], needsInstall: true });
  m.start('a');
  await m.check('a');
  assert.deepEqual(installs, ['a']);
  assert.equal(m.runner('a').restarts, 1);
});

test('does not restart when npm install fails', async () => {
  const { m } = setup({ status: 'updated', changed: ['package.json'], needsInstall: true }, 1);
  m.start('a');
  await m.check('a');
  assert.equal(m.runner('a').restarts, 0);
  assert.equal(m.checks.a.status, 'error');
});

test('pulls but does not start an app that is stopped', async () => {
  const { m } = setup({ status: 'updated', changed: ['a.js'], needsInstall: false });
  await m.check('a');
  assert.equal(m.runner('a').status, 'stopped');
});

test('logs a skip reason once, not every poll', async () => {
  const { m } = setup({ status: 'skipped', reason: 'Folder has uncommitted changes' });
  await m.check('a');
  await m.check('a');
  const r = m.runner('a');
  assert.equal(r.logs.filter((l) => l.includes('uncommitted')).length, 1);
});
