const test = require('node:test');
const assert = require('node:assert/strict');

const now = Date.parse('2026-12-31T00:10:00Z');
const app = { id: 'notes', name: 'Notes', repo: 'example/notes' };
const key = 'example/notes#7';
const base = { apps: [], settings: {}, fixer: { jobs: [], memory: {} } };
const healthy = { phase: 'current', checkedAt: now };
const snapshot = (memory = {}, ci = undefined, state = 'prOpen') => ({
  ...base, apps: [app], updater: { health: healthy },
  tickets: { notes: { at: now, items: [{ number: 7, title: 'Export notes', state }] } },
  fixer: { ...base.fixer, memory: { [key]: memory }, ciStatus: { [key]: ci } },
});
const pr = { pr: 3, head: 'current', at: now, state: 'success', mergeable: true };
const read = async (state) => (await import('../ui/lib/factory-health.ts')).diagnoseFactory(state, now);
const item = async (state) => (await read(state)).items.find((entry) => entry.subject.startsWith('Notes'));

test('staging is a wait and uses the running build rather than the candidate', async () => {
  const result = await read({ ...base, runningBuild: { version: '0.1.0' },
    updater: { revision: '0.2.0', health: { phase: 'staged', installed: '0.1.0' } } });
  assert.equal(result.build.version, '0.1.0');
  assert.equal(result.installed, '0.1.0');
  assert.equal(result.items[0].group, 'waiting');
  assert.match(result.items[0].reason, /staged/i);
  assert.equal(result.items[0].action, undefined);
});

test('failure exposes only a sanitized draft action and details', async () => {
  const result = await read({ ...base, updater: { message: '/Users/private', health: {
    phase: 'failed', failure: { step: 'stage', code: 'step-failed', at: now },
  } } });
  assert.equal(result.items[0].action.kind, 'draft-updater');
  assert.doesNotMatch(JSON.stringify(result), /Users/);
});

test('only tracked managed runners explain an update wait', async () => {
  const update = (managedAppIds, phase = 'available') => ({ ...base, apps: [app], updater: {
    message: 'Variant is running', health: { phase, managedAppIds },
  } });
  assert.equal((await read(update([], 'unchecked'))).items[0].group, 'unknown');
  assert.equal((await read(update([]))).items[0].group, 'waiting');
  const managed = (await read(update(['notes']))).items[0];
  assert.equal(managed.group, 'needs');
  assert.deepEqual(managed.action.target, { tab: 'app', appId: 'notes' });
});

test('incomplete review differs from an internal failure and from stale review evidence', async () => {
  const mem = { pr: 3, checkpointHead: 'current', reviewIncomplete: true };
  const incomplete = await item(snapshot(mem, pr));
  assert.match(incomplete.reason, /incomplete/i);
  assert.equal(incomplete.action.kind, 'pull');
  const concerns = await item(snapshot({ pr: 3, checkpointHead: 'current', reviewedSha: 'current',
    reviewVerdict: 'concerns', reviewRepairStatus: 'manual' }, pr));
  assert.match(concerns.reason, /reported concerns/i);
  assert.doesNotMatch(concerns.reason, /incomplete/i);
  const stale = await item(snapshot({ ...mem, checkpointHead: 'old', reviewedSha: 'old', reviewVerdict: 'clean' }, pr));
  assert.match(stale.reason, /earlier head/i);
  const failed = await item(snapshot({ reportFailure: { stage: 'coding', operation: 'Implementing the ticket' } }, undefined, 'needsHelp'));
  assert.match(failed.reason, /unexpected error/i);
  assert.equal(failed.action.kind, 'navigate');
});

test('CI, capacity and dependency waits have no action, even with an old review hold', async () => {
  const ci = await item(snapshot({ pr: 3, checkpointHead: 'current', reviewIncomplete: true }, { ...pr, state: 'pending' }));
  assert.match(ci.reason, /checks to finish/i);
  for (const entry of [ci, ...await Promise.all([
    "Codex capacity reached Factory's 15% reserve", 'Depends on #4 to be completed',
  ].map((blockedReason) => item(snapshot({ blockedReason, blockedAt: now }, undefined, 'approved'))))]) {
    assert.equal(entry.group, 'waiting');
    assert.equal(entry.action, undefined);
  }
  const held = await item(snapshot({ blockedReason: 'Configured attempt limit (5) has been reached', blockedAt: now }, undefined, 'approved'));
  assert.equal(held.group, 'needs');
  assert.equal(held.action.kind, 'navigate');
});

test('unknown evidence and healthy empty queue are distinct', async () => {
  const missing = await item(snapshot({ pr: 3 }, { ...pr, at: now - 180_000 }));
  assert.equal(missing.group, 'unknown');
  assert.match(missing.evidence.join(' '), /GitHub checks/i);
  const result = await read({ ...base, updater: { health: healthy } });
  assert.equal(result.items.length, 0);
  assert.equal(result.checkedAt, now);
});

test('typed navigation round trips exact ticket IDs and links reject unsafe destinations', async () => {
  const { parseFactoryRoute, factoryRouteHash, githubLink } = await import('../ui/lib/factory-health.ts');
  const target = { tab: 'tickets', appId: 'notes #1', number: 7 };
  assert.deepEqual(parseFactoryRoute(factoryRouteHash(target)), target);
  assert.deepEqual(parseFactoryRoute('#view=health'), { tab: 'health' });
  assert.deepEqual(parseFactoryRoute('#tickets?app=notes&ticket=-1'), { tab: 'tickets' });
  assert.equal(githubLink('example/..', 'pull', 3), null);
  assert.equal(githubLink('example/notes', 'pull', 3), 'https://github.com/example/notes/pull/3');
});

test('app-scoped ticket lists round trip without a ticket parameter', async () => {
  const { parseFactoryRoute, factoryRouteHash } = await import('../ui/lib/factory-health.ts');
  const target = { tab: 'tickets', appId: 'Factory #1' };
  assert.equal(factoryRouteHash(target), '#tickets?app=Factory+%231');
  assert.deepEqual(parseFactoryRoute(factoryRouteHash(target)), target);
});

test('a malformed ticket parameter drops the entire ticket target', async () => {
  const { parseFactoryRoute } = await import('../ui/lib/factory-health.ts');
  for (const ticket of ['', '0', '-1', '1.5', '01', '1e2', '9007199254740992']) {
    assert.deepEqual(parseFactoryRoute(`#tickets?app=notes&ticket=${ticket}`), { tab: 'tickets' }, ticket);
  }
  assert.deepEqual(parseFactoryRoute('#tickets?ticket=7'), { tab: 'tickets' });
  assert.deepEqual(parseFactoryRoute('#view=tickets?app=notes&ticket=7'), { tab: 'tickets', appId: 'notes', number: 7 });
});

test('a recorded action hold is the diagnosis, with its reason and PR link', async () => {
  const held = await item(snapshot({ pr: 3, actionRequired: { id: 'a', kind: 'approve-impact', pr: 3, head: 'current',
    reason: 'This change affects deployment controls.', tried: 'Factory completed the review.', next: '', request: '' } }, pr));
  assert.equal(held.group, 'needs');
  assert.equal(held.reason, 'This change affects deployment controls.');
  assert.equal(held.action.kind, 'pull');
});

test('a replaced Codex model is shown with a way to Settings', async () => {
  const message = 'Model gpt-5.6-terra is no longer available, using gpt-6.3-astra';
  const result = await read({ ...base, updater: { health: healthy },
    fixer: { ...base.fixer, codex: { notices: [{ from: 'gpt-5.6-terra', to: 'gpt-6.3-astra', message }] } } });
  assert.equal(result.items[0].reason, message);
  assert.deepEqual(result.items[0].action.target, { tab: 'settings' });
});
