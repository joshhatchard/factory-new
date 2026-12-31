const test = require('node:test');
const assert = require('node:assert/strict');
const { UsageLedger } = require('../src/main/efficiency');
const { parseEngineOutput } = require('../src/main/engineRunner');
const { ProviderUsage, codexWindows } = require('../src/main/providerUsage');
const { tmpdir } = require('./helpers');

test('provider quota parsers preserve independent windows and ignore unrelated metadata', () => {
  const primary = { usedPercent: 40, windowDurationMins: 300, resetsAt: 2000000000 };
  const secondary = { usedPercent: 95, windowDurationMins: 10080, resetsAt: 2000400000 };
  const bucket = { limitId: 'codex', primary, secondary, ignored: 'private' };
  assert.deepEqual(codexWindows({ rateLimits: bucket, rateLimitsByLimitId: { codex: bucket } }), [
    { name: 'codex · 300 min', remaining: 60, resetsAt: 2000000000000 },
    { name: 'codex · 10080 min', remaining: 5, resetsAt: 2000400000000 },
  ]);
  const parsed = parseEngineOutput('claude', [
    { type: 'assistant', message: { content: [{ text: 'working' }], usage: { output_tokens: 2 } } },
    { type: 'rate_limit_event', rate_limit_info: { utilization: 0.75, resetsAt: 2000000000, rateLimitType: 'five_hour' } },
    { type: 'rate_limit_event', rate_limit_info: { utilization: 0.625, resetsAt: 2000400000 } },
    { type: 'result', result: 'done', usage: { output_tokens: 20 } },
  ].map(JSON.stringify).join('\n'));
  assert.equal(parsed.text, 'done');
  assert.equal(parsed.usage.outputTokens, 20);
  assert.deepEqual(parsed.quotaWindows, [
    { name: 'five_hour', remaining: 25, resetsAt: 2000000000000 },
    { name: 'Reported limit', remaining: 37.5, resetsAt: 2000400000000 },
  ]);
});

test('unavailable and stale quota respect manual settings and conserve mode resumes on fresh data', async () => {
  let now = 1900000000000;
  let windows = [];
  let reads = 0;
  const dataDir = tmpdir();
  const usage = new ProviderUsage({ dataDir, ledger: new UsageLedger(dataDir), now: () => now, readCodex: async () => { reads++; return windows; } });
  const settings = { conserveUsage: true, conserveReservePercent: 30, providerReservePercent: { codex: 10 } };

  await Promise.all([usage.refresh(), usage.refresh()]);
  assert.equal(reads, 1);
  assert.deepEqual(usage.status('codex'), []);
  assert.equal(usage.gate('codex', settings).ok, false);
  assert.equal(usage.gate('codex', { ...settings, engineRemainingPercent: { codex: 25 } }).ok, false);
  assert.equal(usage.gate('codex', { ...settings, engineRemainingPercent: { codex: 35 } }).ok, true);

  now += 31_000;
  windows = [{ name: '5 hour', remaining: 20, resetsAt: now + 150_000 }];
  await usage.refresh();
  assert.equal(usage.gate('codex', settings).ok, false);
  assert.equal(usage.gate('codex', { ...settings, conserveUsage: false }).ok, true);

  now += 122_000;
  assert.equal(usage.status('codex')[0].fresh, false);
  assert.equal(usage.gate('codex', settings).ok, false);
  now += 31_000;
  windows = [];
  await usage.refresh();
  assert.equal(usage.gate('codex', settings).ok, false, 'a reset without a reading cannot authorize conserve mode');
  now += 31_000;
  windows = [{ name: '5 hour', remaining: 95, resetsAt: now + 18_000_000 }];
  await usage.refresh();
  assert.equal(usage.gate('codex', settings).ok, true);
});

test('provider reservations are atomic and rolling spend includes repair and review across tickets', () => {
  let now = Date.now();
  const dataDir = tmpdir();
  const ledger = new UsageLedger(dataDir);
  const usage = new ProviderUsage({ dataDir, ledger, now: () => now });
  const settings = { providerOutputBudget: { claude: 100, codex: 100 } };
  const claude = usage.admit('claude', settings);
  assert.equal(claude.ok, true);
  assert.equal(usage.admit('claude', settings).ok, false);
  const codex = usage.admit('codex', settings);
  assert.equal(codex.ok, true);
  ledger.record({ repo: 'me/app', issue: 1, engine: 'claude', stage: 'retry', usage: { outputTokens: 60 } });
  ledger.record({ repo: 'me/app', issue: 2, engine: 'claude', stage: 'review', usage: { outputTokens: 45 } });
  claude.release();
  codex.release();
  assert.equal(usage.admit('claude', { ...settings, ticketOutputBudget: 100000 }).ok, false);
  assert.equal(usage.gate('codex', settings).ok, true);
  now += 24 * 60 * 60 * 1000 + 1000;
  assert.equal(usage.gate('claude', settings).ok, true);
});
