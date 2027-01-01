const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const { resolve } = require('node:path');
const { compileFunction } = require('node:vm');
const { buildSync } = require('esbuild');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

let quotaUsed, quotaResetCountdown, summarizeQuota;
before(async () => {
  ({ quotaUsed, quotaResetCountdown, summarizeQuota } = await import('../ui/lib/provider-quota.ts'));
});

const windowAt = (name, remaining = 60, fresh = true) => ({ name, remaining, fresh, at: 10, resetsAt: 20 });

test('provider quota displays used percentages from remaining capacity', () => {
  assert.equal(quotaUsed(windowAt('five_hour', 62.5)), 37.5);
  assert.equal(quotaUsed(windowAt('five_hour', 100)), 0);
  assert.equal(quotaUsed(windowAt('five_hour', 0)), 100);
  for (const invalid of [null, NaN, Infinity, -1, 101]) {
    assert.equal(quotaUsed(windowAt('five_hour', invalid)), null);
  }
});

test('sidebar prioritizes identifiable session and weekly windows', () => {
  for (const [session, weekly, additional] of [
    ['five_hour', 'seven_day', 'seven_day_opus'],
    ['codex · 300 min', 'codex · 10080 min', 'codex · primary'],
  ]) {
    const { windows, more } = summarizeQuota([windowAt(additional), windowAt(weekly), windowAt(session)]);
    assert.deepEqual(windows.map(({ label }) => label), ['Session', 'Weekly']);
    assert.equal(windows[0].resetsAt, 20);
    assert.equal(more, 1);
  }
});

test('other windows retain their duration, bucket or reported scope', () => {
  for (const [name, expected] of [
    ['codex · 60 min', 'codex · 60 min'], ['codex · secondary', 'codex · secondary'],
    ['other_bucket · 300 min', 'other bucket · 300 min'], ['seven_day_sonnet', 'Sonnet weekly'],
    ['Reported limit', 'Reported limit'],
  ]) {
    assert.equal(summarizeQuota([windowAt(name)]).windows[0].label, expected);
  }
});

test('missing quota is empty and stale readings carry no used percentage', () => {
  assert.deepEqual(summarizeQuota(), { windows: [], more: 0 });
  const { windows } = summarizeQuota([windowAt('five_hour', 100, false), windowAt('seven_day', 80)]);
  assert.equal(windows[0].fresh, false);
  assert.equal(windows[0].used, null);
  assert.equal(windows[1].used, 20);
});

test('reset countdown follows the clock and handles missing and elapsed resets', () => {
  const reset = 200_000_000;
  assert.equal(quotaResetCountdown(reset, reset - 90_000_000), 'Resets in 1d 1h');
  assert.equal(quotaResetCountdown(reset, reset - 5_700_000), 'Resets in 1h 35m');
  assert.equal(quotaResetCountdown(reset, reset - 60_000), 'Resets in 1m');
  assert.equal(quotaResetCountdown(reset, reset - 59_000), 'Resets in 59s');
  assert.equal(quotaResetCountdown(reset, reset - 1), 'Resets in 1s');
  assert.equal(quotaResetCountdown(reset, reset), 'Reset due');
  assert.equal(quotaResetCountdown(reset, reset + 1000), 'Reset due');
  assert.equal(quotaResetCountdown(null, reset), null);
});

test('Factory regression 1: unavailable engines show quota with selection disabled', () => {
  const { outputFiles: [bundle] } = buildSync({
    absWorkingDir: resolve(__dirname, '..'), entryPoints: ['ui/components/provider-quota.tsx'],
    bundle: true, packages: 'external', platform: 'node', write: false,
  });
  const component = { exports: {} };
  // The client-only busy store has no server snapshot. Read its idle snapshot for this render.
  const renderReact = { ...React, useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot() };
  compileFunction(bundle.text, ['require', 'module'])(
    (id) => id === 'react' ? renderReact : require(id), component,
  );
  const { ProviderQuota } = component.exports;
  const resetsAt = Date.now() + 3600_000;
  const claude = { id: 'claude', name: 'Claude Code', builtIn: true, canDraft: true, installed: false };
  const aider = { id: 'aider', name: 'Aider', builtIn: true, canDraft: false, installed: true };
  const markup = renderToStaticMarkup(React.createElement(ProviderQuota, {
    engines: [claude, aider], defaultEngine: 'aider', onOpen() {},
    providers: {
      claude: { output: 0, windows: [{ ...windowAt('five_hour', 60), resetsAt }] },
      codex: { output: 0, windows: [{ ...windowAt('codex · 300 min', 75), resetsAt }] },
    },
  }));

  assert.match(markup, /40% used/);
  assert.match(markup, /25% used/);
  assert.equal([...markup.matchAll(/Resets in /g)].length, 2);
  const engineButtons = [...markup.matchAll(/<button\b[^>]*aria-pressed="(?:true|false)"[^>]*>/g)].map(([button]) => button);
  assert.deepEqual(engineButtons.map((button) => /\sdisabled=""/.test(button)), [true, true, false]);
});
