const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const { captureRegion, screenPermission, canCapture } = require('../src/main/capture');
const { tmpdir } = require('./helpers');

test('uses screencapture -i on macOS and returns the file', async () => {
  const calls = [];
  const file = await captureRegion(tmpdir(), async (bin, args) => { calls.push([bin, args]); fs.writeFileSync(args[2], 'png'); return { code: 0 }; }, 'darwin');
  assert.equal(calls[0][0], 'screencapture');
  assert.deepEqual(calls[0][1].slice(0, 2), ['-i', '-x']);
  assert.ok(file.endsWith('.png'));
});

test('returns null when the user presses Esc', async () => {
  const file = await captureRegion(tmpdir(), async () => ({ code: 1 }), 'darwin');
  assert.equal(file, null);
});

test('permission status decides whether to capture', () => {
  assert.equal(canCapture('granted'), true);
  assert.equal(canCapture('not-determined'), true);
  assert.equal(canCapture('denied'), false);
  assert.equal(canCapture('restricted'), false);
  assert.equal(canCapture('unknown'), true);
  assert.equal(screenPermission({ getMediaAccessStatus: () => 'denied' }, 'darwin'), 'denied');
  assert.equal(screenPermission({ getMediaAccessStatus: () => 'denied' }, 'linux'), 'unknown');
  assert.equal(screenPermission({ getMediaAccessStatus: () => { throw new Error('x'); } }, 'darwin'), 'unknown');
});

test('surfaces capture command failures and bounds the interactive wait', async () => {
  await assert.rejects(captureRegion(tmpdir(), async (_bin, _args, options) => {
    assert.ok(options.timeoutMs > 0);
    return { code: 1, stderr: 'could not create image' };
  }, 'darwin'), /could not create image/);
});
