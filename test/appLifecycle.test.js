const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const { runInNewContext } = require('node:vm');
const config = require('../src/main/config');
const { AppManager } = require('../src/main/appManager');
const { product } = require('../src/product');
const { tmpdir } = require('./helpers');

async function launch(selectedAppId, apps = [
    { id: 'factory', path: '/factory', name: 'Factory', repo: product.selfRepo.toUpperCase() },
    { id: 'checkout', path: '/checkout', name: 'Factory checkout', repo: product.selfRepo, runCommand: 'npm start' },
    { id: 'variant', path: '/variant', name: 'Variant', repo: 'example/variant' },
], { updateTrial = false } = {}) {
  const cfg = config.normalize({ selectedAppId, apps });
  const calls = [];
  const handlers = new Map();
  let ready;
  let tray;
  let manager;
  const startup = [];
  const ipcMain = Object.assign(new EventEmitter(), { handle: (channel, handler) => handlers.set(channel, handler) });
  const electron = {
    app: Object.assign(new EventEmitter(), {
      setName() {}, setPath() {}, getPath: () => '/data', getVersion: () => '1.2.3', isPackaged: updateTrial, focus() {}, requestSingleInstanceLock: () => true,
      setLoginItemSettings() {},
      whenReady: () => ({ then: (start) => { ready = start; } }),
    }),
    BrowserWindow: class extends EventEmitter {
      webContents = { send() {} };
      isDestroyed() { return false; }
      loadFile(_path, { hash }) {
        startup.push(['window', hash]);
        const frame = {};
        this.webContents.mainFrame = frame;
        ipcMain.emit('factory:rendered', { sender: this.webContents, senderFrame: frame });
        return Promise.resolve();
      }
      show() { calls.push(['open']); }
      focus() {}
    },
    Tray: class {
      setTitle() {}
      setToolTip() {}
      setContextMenu(items) { tray = items; }
    },
    Menu: { setApplicationMenu() {}, buildFromTemplate: (items) => items },
    ipcMain,
    nativeImage: { createEmpty: () => ({ isEmpty: () => true }), createFromPath: () => ({ isEmpty: () => true }) },
  };
  class TestManager extends AppManager {
    constructor(options) {
      super({ ...options, makeRunner: (app) => Object.assign(new EventEmitter(), {
        status: 'stopped',
        start() { calls.push(['start', app.id]); this.status = 'running'; this.emit('status'); },
        stop() { calls.push(['stop', app.id]); this.status = 'stopped'; this.emit('status'); },
        restart() { calls.push(['restart', app.id]); },
      }), checkForUpdate: async (dir) => { calls.push(['check', dir]); return { status: 'up-to-date' }; } });
      manager = this;
    }
    startWatching() { startup.push(['watch']); }
  }
  const filename = require.resolve('../src/main/main');
  const requireFromMain = createRequire(filename);
  const overrides = {
    electron, './config': { ...config, load: () => cfg, save() {} }, './appManager': { AppManager: TestManager },
    './log': { setup() {} }, './singleton': { clearStaleLock() {} }, './shell': { loadShellPath: async () => {} },
    './feedback': { setup: () => ({}) },
    './fixerExt': { setup: () => ({ start: () => startup.push(['ticket work']) }) },
    './updater': { setup: () => ({}), startupTrial: async () => async () => startup.push(['trial accepted']) },
  };
  runInNewContext(fs.readFileSync(filename, 'utf8'), {
    require: (id) => overrides[id] || requireFromMain(id), module: {}, __dirname: path.dirname(filename),
    process: { platform: updateTrial ? 'darwin' : process.platform, env: updateTrial ? { FACTORY_UPDATE_TRIAL: 'test' } : {} },
    setTimeout, clearTimeout,
  }, { filename });
  await ready();
  return { calls, manager, startup, invoke: (channel, ...args) => handlers.get(channel)(null, ...args), tray: () => tray };
}

test('launching with Factory selected leaves both checkouts without runners', async () => {
  const { calls, manager, invoke } = await launch('factory');
  assert.deepEqual(calls, []);
  assert.equal(manager.runners.size, 0);
  assert.equal(invoke('state').runningBuild.version, '1.2.3');
  assert.equal(invoke('state').selectedAppId, 'factory');
  assert.equal(invoke('state').apps.find((app) => app.id === 'factory').status, 'running');
  await invoke('settings:set', 'fixerPaused', true);
  assert.equal(invoke('state').settings.fixerPaused, true);
  assert.equal(invoke('state').apps.find((app) => app.id === 'factory').status, 'running');
  assert.equal(manager.runners.size, 0);
});

test('selecting or opening a Factory checkout keeps process controls inert', async () => {
  const { calls, manager, invoke, tray } = await launch('variant');
  await invoke('app:select', 'checkout');
  assert.equal(invoke('state').selectedAppId, 'checkout');
  assert.equal(invoke('state').apps.find((app) => app.id === 'checkout').repo, product.selfRepo);
  const item = tray().find(({ label }) => label.startsWith('Factory checkout'));
  assert.match(item.label, /running$/);
  assert.equal(item.submenu, undefined);
  item.click();
  for (const action of ['start', 'stop', 'restart', 'check']) await invoke(`app:${action}`, 'checkout');
  await manager.checkAll();
  assert.equal(manager.runners.has('checkout'), false);
  assert.deepEqual(calls, [['open'], ['check', '/variant']]);
});

test('clearing the ticket repo keeps a Factory checkout protected through relaunch', async (t) => {
  const { calls, invoke, tray } = await launch('checkout');
  await invoke('app:update', 'checkout', { repo: null });
  const state = invoke('state');
  const checkout = state.apps.find((app) => app.id === 'checkout');
  assert.equal(checkout.repo, null);
  assert.equal(checkout.isFactory, true);
  assert.equal(checkout.status, 'running');
  assert.equal(tray().find(({ label }) => label.startsWith('Factory checkout')).submenu, undefined);
  for (const action of ['start', 'stop', 'restart', 'check']) await invoke(`app:${action}`, 'checkout');
  assert.deepEqual(calls, []);

  const dir = tmpdir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'config.json');
  config.save(file, state);
  const saved = config.load(file);
  const restored = await launch(saved.selectedAppId, saved.apps);
  assert.deepEqual(restored.calls, []);
  assert.equal(restored.manager.runners.size, 0);
});

test('a saved Factory checkout without a repo is identified from its package metadata', async (t) => {
  const dir = tmpdir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
    factoryProduct: { appId: product.appId, selfRepo: product.selfRepo }, scripts: { start: 'electron .' },
  }));
  const { calls, invoke } = await launch('checkout', [{ id: 'checkout', path: dir, runCommand: 'npm start' }]);
  assert.equal(invoke('state').apps[0].isFactory, true);
  assert.deepEqual(calls, []);
});

test('managed apps stay stopped at launch and still start through IPC and tray controls', async () => {
  const { calls, manager, startup, invoke, tray } = await launch('variant');
  const control = (label) => tray().find((item) => item.label.startsWith('Variant')).submenu.find((item) => item.label === label);
  assert.deepEqual(startup, [['window', ''], ['ticket work'], ['watch']]);
  assert.equal(invoke('state').selectedAppId, 'variant');
  assert.equal(invoke('state').apps.find((app) => app.id === 'variant').status, 'stopped');
  assert.equal(manager.runners.size, 0);
  assert.equal(control('Restart').enabled, false);
  await invoke('app:start', 'variant');
  assert.equal(invoke('state').apps.find((app) => app.id === 'variant').status, 'running');
  assert.equal(control('Restart').enabled, true);
  await control('Restart').click();
  await control('Stop').click();
  assert.equal(control('Restart').enabled, false);
  await control('Start').click();
  assert.deepEqual(calls, [['start', 'variant'], ['restart', 'variant'], ['stop', 'variant'], ['start', 'variant']]);
});

test('a self-update trial relaunch resumes ticket work with managed apps stopped', async () => {
  const { calls, manager, startup, invoke } = await launch('variant', undefined, { updateTrial: true });
  assert.deepEqual(startup, [['window', ''], ['trial accepted'], ['ticket work'], ['watch']]);
  assert.deepEqual(calls, [['open']]);
  assert.equal(invoke('state').selectedAppId, 'variant');
  assert.equal(invoke('state').apps.find((app) => app.id === 'variant').status, 'stopped');
  assert.equal(manager.runners.size, 0);
});
