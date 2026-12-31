const { test, before } = require('node:test');
const assert = require('node:assert/strict');

let quotaUsed, summarizeQuota;
before(async () => {
  ({ quotaUsed, summarizeQuota } = await import('../ui/lib/provider-quota.ts'));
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
