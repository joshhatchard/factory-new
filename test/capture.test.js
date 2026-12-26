const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const { captureRegion } = require('../src/main/capture');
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
