const { test, before } = require('node:test');
const assert = require('node:assert/strict');

let groupApps;
before(async () => {
  ({ groupApps } = await import('../ui/lib/app-switcher.ts'));
});

const variant = { id: 'variant', name: 'Variant', repo: 'joshhatchard/variant' };
const unrelated = { id: 'other-factory', name: 'Factory', repo: 'someone/factory-new' };
const local = { id: 'local', name: 'Local', repo: null };

test('the Factory repository gets its own group once and other apps keep their order', () => {
  const factory = { id: 'factory', name: 'Renamed project', repo: 'joshhatchard/factory-new' };
  const { factoryApps, otherApps } = groupApps([variant, factory, unrelated, local]);
  assert.deepEqual(factoryApps, [factory]);
  assert.deepEqual(otherApps, [variant, unrelated, local]);
  assert.equal(factoryApps[0], factory);
});

test('the Factory group is empty without the Factory repository', () => {
  const apps = [variant, unrelated, local];
  assert.deepEqual(groupApps(apps), { factoryApps: [], otherApps: apps });
});

test('repository matching is case insensitive', () => {
  const factory = { id: 'factory', name: 'Factory', repo: 'JoshHatchard/Factory-New' };
  assert.deepEqual(groupApps([factory]), { factoryApps: [factory], otherApps: [] });
});

test('duplicate Factory registrations share one entry and keep the selected checkout visible', () => {
  const factory = { id: 'factory', name: 'Factory', repo: 'joshhatchard/factory-new' };
  const checkout = { id: 'checkout', name: 'Another checkout', repo: 'JoshHatchard/Factory-New' };
  const apps = [variant, factory, unrelated, checkout, local];
  const otherApps = [variant, unrelated, local];

  assert.deepEqual(groupApps(apps, variant.id), { factoryApps: [factory], otherApps });
  assert.deepEqual(groupApps(apps, factory.id), { factoryApps: [factory], otherApps });
  assert.deepEqual(groupApps(apps, checkout.id), { factoryApps: [checkout], otherApps });
});
