const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const { tmpdir } = require('./helpers');

function fixture(t, screenPermission, captureRegion) {
  const handlers = new Map();
  class BrowserWindow {
    visible = true;
    static getAllWindows() { return [factoryWindow]; }
    isVisible() { return this.visible; }
    hide() { this.visible = false; }
    close() {}
    isDestroyed() { return false; }
    loadFile() {}
    on() {}
  }
  const factoryWindow = new BrowserWindow();
  const capture = { ...require('../src/main/capture'), captureRegion, screenPermission };
  const electron = {
    BrowserWindow,
    app: { on() {} },
    ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
  };

  const load = Module._load;
  const mockLoad = t.mock.method(Module, '_load', function (id, ...args) {
    if (id === 'electron') return electron;
    if (id === './capture' && args[0]?.filename === require.resolve('../src/main/feedback')) return capture;
    return load.call(this, id, ...args);
  });
  try {
    const id = require.resolve('../src/main/feedback');
    delete require.cache[id];
    require(id).setup({
      dataDir: tmpdir(), broadcast() {}, updateHeld: () => false,
      getConfig: () => ({ apps: [], settings: {} }),
    });
  } finally {
    mockLoad.mock.restore();
  }
  return { handlers, factoryWindow };
}

test('keeps the Factory window visible during and after a canceled feedback capture', async (t) => {
  const captureRegion = t.mock.fn(async () => {
    assert.equal(factoryWindow.isVisible(), true, 'Factory stays visible during capture');
    return null; // The user pressed Esc.
  });
  const { handlers, factoryWindow } = fixture(t, () => 'granted', captureRegion);
  await handlers.get('feedback:start')();

  assert.equal(captureRegion.mock.callCount(), 1);
  assert.equal(factoryWindow.isVisible(), true, 'Factory stays visible after capture is canceled');
});

test('explains Screen Recording before attempting the first capture and handles denial', async (t) => {
  let permission = 'not-determined';
  const captureRegion = t.mock.fn(async () => { permission = 'denied'; return null; });
  const { handlers } = fixture(t, () => permission, captureRegion);
  await handlers.get('feedback:start')();
  assert.equal(handlers.get('feedback:init')().screenNotice, 'intro');
  assert.equal(captureRegion.mock.callCount(), 0);

  await handlers.get('feedback:request-screen')();
  assert.equal(handlers.get('feedback:init')().screenNotice, 'blocked');
  assert.equal(captureRegion.mock.callCount(), 1);
});
