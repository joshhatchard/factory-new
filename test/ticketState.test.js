const test = require('node:test');
const assert = require('node:assert');
const { label } = require('../src/renderer/ticket-state');

test('approved tickets show Blocked only while a blocker reason is present', () => {
  assert.deepEqual(label({ state: 'approved' }, { blockedReason: 'Configured attempt limit reached' }), ['Blocked', 'bad']);
  assert.deepEqual(label({ state: 'approved' }, {}), ['Queued', 'accent']);
  assert.deepEqual(label({ state: 'approved' }, null), ['Queued', 'accent']);
});
