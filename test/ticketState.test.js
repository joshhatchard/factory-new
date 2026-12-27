const test = require('node:test');
const assert = require('node:assert');
const { label } = require('../src/renderer/ticket-state');

test('approved tickets show Blocked only while a blocker reason is present', () => {
  assert.deepEqual(label({ state: 'approved' }, { blockedReason: 'Configured attempt limit reached' }), ['Blocked', 'bad']);
  assert.deepEqual(label({ state: 'approved' }, {}), ['Queued', 'accent']);
  assert.deepEqual(label({ state: 'approved' }, null), ['Queued', 'accent']);
});

test('an open PR with reviewer concerns does not look ready', () => {
  assert.deepEqual(label({ state: 'prOpen' }, { reviewVerdict: 'concerns' }), ['Review concerns', 'bad']);
  assert.deepEqual(label({ state: 'prOpen' }, { reviewRepairStatus: 'manual' }), ['Review concerns', 'bad']);
  assert.deepEqual(label({ state: 'prOpen' }, { reviewVerdict: 'clean', reviewRepairStatus: 'reviewed' }), ['PR open', 'ok']);
});
