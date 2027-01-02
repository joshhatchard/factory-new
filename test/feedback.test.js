const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const Module = require('node:module');
const { tmpdir } = require('./helpers');
const { defaults } = require('../src/main/config');

function fixture(t, { screenPermission = () => 'granted', captureRegion = t.mock.fn(async () => null) } = {}) {
  const handlers = new Map();
  const windows = [];
  const notifications = [];
  class BrowserWindow extends EventEmitter {
    visible = true;
    destroyed = false;
    webContents = {};
    constructor() { super(); windows.push(this); }
    hide() { this.visible = false; }
    show() { this.visible = true; }
    focus() { this.focused = true; }
    close() {
      let prevented = false;
      this.emit('close', { preventDefault() { prevented = true; } });
      if (prevented) return;
      this.destroyed = true;
      this.visible = false;
      this.emit('closed');
    }
    isDestroyed() { return this.destroyed; }
    async loadFile() {}
  }

  const factoryWindow = new BrowserWindow();
  let shortcut;
  const electron = {
    BrowserWindow,
    app: { on() {} },
    globalShortcut: { unregisterAll() {}, register(_accel, click) { shortcut = click; return true; } },
    ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
    Notification: class {
      static isSupported() { return true; }
      constructor(options) { this.options = options; }
      show() { notifications.push(this.options); }
    },
  };
  const capture = { ...require('../src/main/capture'), captureRegion, screenPermission };
  const gh = {
    ensureLabels: async () => {},
    listIssues: async () => [],
    createIssue: t.mock.fn(async (_repo, fields) => ({ number: 42, ...fields })),
    updateIssue: async (_repo, number, fields) => ({ number, title: 'Filed feedback', ...fields }),
  };
  const cfg = defaults();
  cfg.apps = [
    { id: 'app', name: 'Example', repo: 'owner/example' },
    { id: 'factory', name: 'Factory', repo: 'owner/factory-fork', isFactory: true },
  ];
  cfg.selectedAppId = 'app';
  const ctx = {
    dataDir: tmpdir(), broadcast() {}, updateHeld: () => false,
    manager: { status: () => 'stopped' }, getConfig: () => cfg,
  };

  const id = require.resolve('../src/main/feedback');
  const load = Module._load;
  const mockLoad = t.mock.method(Module, '_load', function (name, ...args) {
    if (name === 'electron') return electron;
    if (name === './capture' && args[0]?.filename === id) return capture;
    if (name === './github' && args[0]?.filename === id) return { makeGh: () => gh };
    return load.call(this, name, ...args);
  });
  let feedback;
  try {
    delete require.cache[id];
    feedback = require(id).setup(ctx);
  } finally {
    mockLoad.mock.restore();
  }
  ctx.tickets.writeUp = async () => null;
  feedback.onSettings('shortcut');
  const invoke = (channel, payload) => handlers.get(`feedback:${channel}`)({ sender: windows.at(-1).webContents }, payload);
  return { invoke, windows, factoryWindow, notifications, captureRegion, gh, feedback, shortcut, service: ctx.tickets };
}

const draft = { appId: 'factory', comment: 'Keep these draft words', includeScreenshot: true };

test('sidebar opens a text draft immediately even if interactive capture would hang', async (t) => {
  const captureRegion = t.mock.fn(() => new Promise(() => {}));
  const { invoke, windows } = fixture(t, { captureRegion });
  const opening = invoke('start');
  assert.equal(windows.length, 2, 'feedback window opens before waiting for any capture');
  assert.equal(captureRegion.mock.callCount(), 0);
  await opening;
});

test('GitHub creation failure leaves the window open and rejects the submit IPC', async (t) => {
  const { invoke, windows, gh } = fixture(t);
  gh.createIssue = async () => { throw new Error('GitHub offline'); };
  await invoke('start');
  const popup = windows[1];
  const filing = invoke('submit', draft);
  assert.equal(popup.isDestroyed(), false, 'draft stays open while filing');
  await assert.rejects(filing, /GitHub offline/);
  assert.equal(popup.isDestroyed(), false);
});

test('menu and shortcut reuse the open draft without checking permissions', async (t) => {
  const screenPermission = t.mock.fn(() => 'denied');
  const { invoke, windows, feedback, shortcut, captureRegion } = fixture(t, { screenPermission });
  feedback.menuItems()[0].click();
  const popup = windows[1];
  shortcut();
  await invoke('start');
  assert.equal(windows.length, 2);
  assert.equal(popup.focused, true);
  assert.equal(screenPermission.mock.callCount(), 0);
  assert.equal(captureRegion.mock.callCount(), 0);
  assert.equal(invoke('init').screenNotice, null);
});

test('only an explicit attachment requests access, and denial returns to the open draft', async (t) => {
  let permission = 'not-determined';
  const captureRegion = t.mock.fn(async () => { permission = 'denied'; return null; });
  const { invoke, windows } = fixture(t, { screenPermission: () => permission, captureRegion });
  await invoke('start');
  assert.deepEqual(await invoke('attach'), { screenNotice: 'intro', screenshot: null });
  assert.equal(captureRegion.mock.callCount(), 0);
  assert.deepEqual(await invoke('request-screen'), { screenNotice: 'blocked', screenshot: null });
  assert.deepEqual(await invoke('attach'), { screenNotice: 'blocked', screenshot: null });
  assert.equal(captureRegion.mock.callCount(), 1);
  assert.equal(windows.length, 2);
  assert.equal(windows[1].focused, true);
});

test('capture hides only the draft and restores the same window after cancel or error', async (t) => {
  let finishCapture;
  const captureRegion = t.mock.fn(() => new Promise((resolve) => { finishCapture = resolve; }));
  const { invoke, windows, factoryWindow, shortcut } = fixture(t, { captureRegion });
  await invoke('start');
  const popup = windows[1];
  const capturing = invoke('attach');
  assert.equal(popup.visible, false);
  assert.equal(factoryWindow.visible, true);
  shortcut();
  assert.equal(popup.visible, false, 'repeated feedback does not appear in the capture');
  await assert.rejects(invoke('attach'), /current feedback action/);
  await assert.rejects(invoke('submit', draft), /current feedback action/);
  finishCapture('/fake/screenshot.png');
  assert.equal((await capturing).screenshot, '/fake/screenshot.png');
  assert.equal(popup.visible, true);
  assert.equal(popup.focused, true);

  captureRegion.mock.mockImplementationOnce(async () => null);
  assert.equal((await invoke('attach')).screenshot, '/fake/screenshot.png');
  captureRegion.mock.mockImplementationOnce(async () => { throw new Error('Capture helper failed'); });
  await assert.rejects(invoke('attach'), /Capture helper failed/);
  assert.equal(invoke('init').screenshot, '/fake/screenshot.png');
  assert.equal(windows.length, 2);
  assert.equal(popup.visible, true);

  invoke('cancel');
  await invoke('start');
  assert.equal(popup.isDestroyed(), true);
  assert.equal(invoke('init').screenshot, null, 'a new draft starts clean');
});

test('one submission stays open until confirmed, routes by app, and survives a GitHub refresh error', async (t) => {
  const { invoke, windows, notifications, gh, service } = fixture(t);
  let finishUpdate;
  gh.updateIssue = (_repo, number, fields) => new Promise((resolve) => {
    finishUpdate = () => resolve({ number, title: 'Filed feedback', ...fields });
  });
  gh.listIssues = async (_repo, _label, state) => {
    if (state === 'all') throw new Error('GitHub refresh unavailable');
    return [];
  };

  await invoke('start');
  const popup = windows[1];
  const filing = invoke('submit', draft);
  await new Promise(setImmediate);
  await assert.rejects(invoke('submit', draft), /current feedback action/);
  invoke('cancel');
  assert.equal(popup.visible, true);
  assert.deepEqual(notifications, []);
  assert.equal(gh.createIssue.mock.callCount(), 1);
  const [repo, payload] = gh.createIssue.mock.calls[0].arguments;
  assert.equal(repo, 'owner/factory-fork');
  assert.match(payload.body, /Keep these draft words/);
  finishUpdate();
  await filing;
  assert.equal(service.state().tickets.factory.error, 'Loading tickets for owner/factory-fork failed: GitHub refresh unavailable. Factory kept the last list it loaded. Factory retries automatically.');
  assert.equal(popup.isDestroyed(), true);
  assert.equal(notifications[0].title, 'Ticket #42 filed');
  assert.equal(gh.createIssue.mock.callCount(), 1);
});

test('an invalid GitHub issue cannot report success or close the draft', async (t) => {
  const { invoke, windows, gh, notifications } = fixture(t);
  gh.createIssue.mock.mockImplementation(async () => ({ number: 0 }));
  await invoke('start');
  await assert.rejects(invoke('submit', draft), /GitHub did not confirm/);
  assert.equal(windows[1].visible, true);
  assert.deepEqual(notifications, []);
});
