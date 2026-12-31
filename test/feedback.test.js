const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const { tmpdir } = require('./helpers');

test('keeps the Factory window visible during and after a canceled feedback capture', async (t) => {
  const handlers = new Map();
  class BrowserWindow {
    visible = true;
    static getAllWindows() { return [factoryWindow]; }
    isVisible() { return this.visible; }
    hide() { this.visible = false; }
    loadFile() {}
    on() {}
  }
  const factoryWindow = new BrowserWindow();
  const captureRegion = t.mock.fn(async () => {
    assert.equal(factoryWindow.isVisible(), true, 'Factory stays visible during capture');
    return null; // The user pressed Esc.
  });
  const capture = { ...require('../src/main/capture'), captureRegion, screenPermission: () => 'granted' };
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
    require('../src/main/feedback').setup({ dataDir: tmpdir(), broadcast() {}, updateHeld: () => false });
  } finally {
    mockLoad.mock.restore();
  }

  await handlers.get('feedback:start')();

  assert.equal(captureRegion.mock.callCount(), 1);
  assert.equal(factoryWindow.isVisible(), true, 'Factory stays visible after capture is canceled');
});
