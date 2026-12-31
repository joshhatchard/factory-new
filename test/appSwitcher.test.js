const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const { readProduct, updateMode, UPDATE_DISTRIBUTION, INTERNAL_CHANNEL } = require('../src/product');

const official = readProduct({ appId: 'com.joshhatchard.factory', selfRepo: 'joshhatchard/factory-new' });

let groupApps, ticketWorkStatus, updateStatusText;
before(async () => {
  ({ groupApps, ticketWorkStatus, updateStatusText } = await import('../ui/lib/app-switcher.ts'));
});

const variant = { id: 'variant', name: 'Variant', repo: 'joshhatchard/variant' };
const unrelated = { id: 'other-factory', name: 'Factory', repo: 'someone/factory-new' };
const local = { id: 'local', name: 'Local', repo: null };
const classify = (apps, build = official) => apps.map((app) => ({ ...app, isFactory: build.isSelfRepo(app.repo) }));

test('the Factory repository gets its own group once and other apps keep their order', () => {
  const [other, factory, unrelatedApp, localApp] = classify([
    variant, { id: 'factory', name: 'Renamed project', repo: 'joshhatchard/factory-new' }, unrelated, local,
  ]);
  const { factoryApps, otherApps } = groupApps([other, factory, unrelatedApp, localApp]);
  assert.equal(official.appId, 'com.joshhatchard.factory');
  assert.equal(official.supportsSelfUpdate, true);
  assert.deepEqual(factoryApps, [factory]);
  assert.deepEqual(otherApps, [other, unrelatedApp, localApp]);
  assert.equal(factoryApps[0], factory);
});

test('the Factory group is empty without the Factory repository', () => {
  const apps = classify([variant, unrelated, local]);
  assert.deepEqual(groupApps(apps), { factoryApps: [], otherApps: apps });
});

test('repository matching is case insensitive', () => {
  const [factory] = classify([{ id: 'factory', name: 'Factory', repo: 'JoshHatchard/Factory-New' }]);
  assert.deepEqual(groupApps([factory]), { factoryApps: [factory], otherApps: [] });
});

test('all Factory checkouts remain available to the sidebar selector', () => {
  const factory = { id: 'factory', name: 'Factory', repo: 'joshhatchard/factory-new' };
  const checkout = { id: 'checkout', name: 'Another checkout', repo: 'JoshHatchard/Factory-New' };
  const [other, primary, unrelatedApp, alternate, localApp] = classify([variant, factory, unrelated, checkout, local]);
  const apps = [other, primary, unrelatedApp, alternate, localApp];

  assert.deepEqual(groupApps(apps), { factoryApps: [primary, alternate], otherApps: [other, unrelatedApp, localApp] });
});

test('Factory ticket work follows the scheduler even when working on another repo', () => {
  const settings = { fixerPaused: false };
  const fixer = { jobs: [] };
  assert.equal(ticketWorkStatus({ settings, fixer }), 'Idle');
  fixer.jobs.push({ appId: variant.id });
  assert.equal(ticketWorkStatus({ settings, fixer }), 'Active');
  fixer.jobs.pop();
  fixer.processingTicket = true;
  assert.equal(ticketWorkStatus({ settings, fixer }), 'Active');
  settings.fixerPaused = true;
  assert.equal(ticketWorkStatus({ settings, fixer }), 'Paused');
});

test('Factory update status shows the real wait and next action', () => {
  const { updateWait } = require('../src/main/updater');
  const message = 'Update available.';
  const wait = updateWait('available', [variant.name], true);
  assert.match(updateStatusText({ message, wait }), /waiting for Variant to stop.*continues automatically/);
  assert.match(updateStatusText({ message, wait: updateWait('available', [], true) }), /checks again automatically/);
  assert.equal(updateStatusText({ message, wait: null }), message);
});

test('a fork recognizes its own checkouts without enabling signed updates', () => {
  const fork = readProduct({ appId: 'org.example.factory', selfRepo: 'Example/Factory-Workbench' });
  const [checkout, upstream, other] = classify([
    { id: 'fork', name: 'Workbench', repo: 'example/factory-workbench' },
    { id: 'upstream', name: 'Factory', repo: 'joshhatchard/factory-new' },
    unrelated,
  ], fork);
  assert.deepEqual(groupApps([upstream, checkout, other]), { factoryApps: [checkout], otherApps: [upstream, other] });
  assert.equal(fork.supportsSelfUpdate, false);
  assert.equal(updateMode(fork), null);
  assert.equal(updateMode(fork, UPDATE_DISTRIBUTION.channel), null);
  assert.equal(readProduct({ appId: official.appId, selfRepo: fork.selfRepo }).supportsSelfUpdate, false);
  assert.equal(readProduct({ appId: fork.appId, selfRepo: official.selfRepo }).supportsSelfUpdate, false);
});

test('official local, release and rehearsal builds select separate update routes', () => {
  assert.equal(updateMode(official), 'local');
  assert.equal(updateMode(official, UPDATE_DISTRIBUTION.channel), 'release');
  assert.equal(updateMode(official, INTERNAL_CHANNEL), null);
  assert.equal(updateMode(official, 'mac-stable-v2'), null);
});

test('misconfigured product metadata is rejected', () => {
  for (const appId of [undefined, '', 'factory', 'your.id', 'org.example /factory']) {
    assert.throws(() => readProduct({ appId, selfRepo: official.selfRepo }), /factoryProduct\.appId/);
  }
  for (const selfRepo of [undefined, '', 'factory', 'https://github.com/example/factory', 'example/..', 'example/factory.git', 'example/factory?ref=main']) {
    assert.throws(() => readProduct({ appId: official.appId, selfRepo }), /factoryProduct\.selfRepo/);
  }
});
