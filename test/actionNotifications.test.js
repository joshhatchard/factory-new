const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ActionNotifications } = require('../src/main/actionNotifications');

function fixture(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-action-alert-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const shown = [], bounces = [], targets = [];
  let supported = true;
  class Notification extends EventEmitter {
    static isSupported() { return supported; }
    constructor(options) { super(); this.options = options; }
    show() { shown.push(this); }
  }
  const options = {
    dataDir, platform: 'darwin', Notification,
    app: { dock: { bounce: (kind) => bounces.push(kind) } },
    navigate: (target) => targets.push(target),
  };
  const action = {
    id: 'a'.repeat(64), kind: 'approve-impact', appId: 'fixture', repo: 'demo/fixture',
    ticket: 7, pr: 12, request: 'Review and acknowledge the impact in Factory.',
  };
  return { options, action, shown, bounces, targets, disable: () => { supported = false; } };
}

test('an action alerts once across polls and restarts, and click only navigates', (t) => {
  const f = fixture(t);
  const notifier = new ActionNotifications(f.options);
  for (let i = 0; i < 5; i++) notifier.publish(f.action);
  const restarted = new ActionNotifications(f.options);
  restarted.publish(f.action);
  assert.equal(f.shown.length, 1);
  assert.deepEqual(f.shown[0].options, {
    title: 'Factory needs your acknowledgement',
    body: 'demo/fixture #7, PR #12\nReview and acknowledge the impact in Factory.',
    silent: false,
  });
  assert.deepEqual(f.bounces, ['informational']);
  assert.deepEqual(f.targets, []);
  f.shown[0].emit('click');
  assert.deepEqual(f.targets, [{ appId: 'fixture', ticket: 7, pr: 12, repo: 'demo/fixture' }]);
  // A hold that is not on the alert list stays quiet until it stalls.
  restarted.publish({ ...f.action, id: 'c'.repeat(64), kind: 'inspect-ci' });
  assert.equal(f.shown.length, 1);
  restarted.publish({ ...f.action, id: 'b'.repeat(64), kind: 'repair-exhausted' });
  assert.equal(f.shown.length, 2);
  assert.equal(f.bounces.length, 2);
});

test('waits, closed tickets and success stay quiet, with a safe unavailable fallback', (t) => {
  const f = fixture(t);
  const notifier = new ActionNotifications(f.options);
  const apps = [{ id: 'fixture', repo: 'demo/fixture' }];
  const records = { 'demo/fixture#7': { blockedReason: 'Waiting for GitHub checks' } };
  notifier.poll(apps, records);
  for (const inactive of [{ cancelled: true }, { outcomeRecorded: true }, { pullClosed: true }]) {
    records['demo/fixture#7'] = { actionRequired: f.action, ...inactive };
    notifier.poll(apps, records);
  }
  assert.deepEqual(f.shown, []);
  assert.deepEqual(f.bounces, []);
  f.disable();
  records['demo/fixture#7'] = { actionRequired: f.action };
  notifier.poll(apps, records);
  new ActionNotifications(f.options).poll(apps, records);
  assert.deepEqual(f.bounces, ['informational']);
  assert.deepEqual(f.shown, []);
  assert.equal(records['demo/fixture#7'].actionRequired, f.action);
});
