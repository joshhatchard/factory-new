const test = require('node:test');
const assert = require('node:assert');
const labels = require('../src/main/labels');

test('stateOf reads the state label', () => {
  assert.equal(labels.stateOf([{ name: 'factory' }, { name: 'factory:draft' }]), 'draft');
  assert.equal(labels.stateOf(['factory', 'factory:pr-open']), 'prOpen');
  assert.equal(labels.stateOf(['factory']), 'new');
});

test('withState swaps only the state label and keeps others', () => {
  const out = labels.withState(['bug', 'factory', 'factory:draft', 'engine:codex'], 'approved');
  assert.deepEqual(out.sort(), ['bug', 'engine:codex', 'factory', 'factory:approved'].sort());
  assert.deepEqual(labels.withState([], 'drafting'), ['factory', 'factory:drafting']);
});

test('engine labels', () => {
  assert.equal(labels.engineOf(['factory', 'engine:gemini']), 'gemini');
  assert.equal(labels.engineOf(['factory']), null);
  assert.deepEqual(labels.withEngine(['factory', 'engine:gemini'], 'claude'), ['factory', 'engine:claude']);
  assert.deepEqual(labels.withEngine(['factory', 'engine:gemini'], null), ['factory']);
});
