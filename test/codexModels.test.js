const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { CodexModels, clampEffort, isModelError } = require('../src/main/codexModels');
const { runEngine, parseEngineOutput } = require('../src/main/engineRunner');
const { UsageLedger } = require('../src/main/efficiency');
const config = require('../src/main/config');
const { tmpdir } = require('./helpers');

const LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];
const entry = (slug, priority, extra = {}) => ({ slug, priority, visibility: 'list', supported_in_api: true,
  supported_reasoning_levels: LEVELS.map((effort) => ({ effort })), ...extra });
// Out of priority order on purpose.
const LIST = [entry('gpt-6.2-sol', 3), entry('gpt-6.3-astra', 1), entry('gpt-reserve', 0, { visibility: 'hide' }), entry('gpt-6-luna', 9), entry('gpt-5.6-luna', 10)];

function home(models = LIST, toml = '') {
  const dir = tmpdir('factory-codex-home-');
  if (models != null) fs.writeFileSync(path.join(dir, 'models_cache.json'), typeof models === 'string' ? models : JSON.stringify({ models }));
  if (toml) fs.writeFileSync(path.join(dir, 'config.toml'), toml);
  return dir;
}

test('Auto resolves to gpt-6.3-astra at medium for normal and planner, and luna for small', () => {
  const catalog = new CodexModels({ home: home() });
  for (const role of ['normal', 'planner']) {
    assert.deepEqual(catalog.resolve({ model: '', role }), { model: 'gpt-6.3-astra', effort: 'medium', fallback: null, unavailable: false });
  }
  assert.equal(catalog.resolve({ role: 'small' }).model, 'gpt-6-luna');
  assert.equal(new CodexModels({ home: home([entry('gpt-6.3-astra', 1)]) }).resolve({ role: 'small' }).model, 'gpt-6.3-astra');
  assert.equal(config.defaults().settings.codexEffort, 'medium');
});

test('a listed pin is used, and a removed pin or CLI default is replaced with a notice', () => {
  const catalog = new CodexModels({ home: home(LIST, 'model = "gpt-5.6-terra"\n') });
  assert.equal(catalog.resolve({ model: 'gpt-6.2-sol' }).model, 'gpt-6.2-sol');
  assert.equal(catalog.resolve({ model: 'gpt-6.2-sol' }).fallback, null);
  assert.deepEqual(catalog.resolve({ model: 'gpt-5.5' }).fallback, { from: 'gpt-5.5', to: 'gpt-6.3-astra' });
  assert.deepEqual(catalog.resolve({}).fallback, { from: 'gpt-5.6-terra', to: 'gpt-6.3-astra' });
  assert.deepEqual(catalog.describe({ codexNormalModel: 'gpt-5.6-terra' }).notices.map((n) => n.message),
    ['Model gpt-5.6-terra is no longer available, using gpt-6.3-astra']);
});

test('the list is reread when the file changes', () => {
  const dir = home([entry('gpt-6.3-astra', 1)]);
  const catalog = new CodexModels({ home: dir });
  assert.equal(catalog.resolve({}).model, 'gpt-6.3-astra');
  fs.writeFileSync(path.join(dir, 'models_cache.json'), JSON.stringify({ models: [entry('gpt-7-nova', 1)] }));
  assert.equal(catalog.resolve({}).model, 'gpt-7-nova');
});

test('a missing or corrupt list passes the configured model through, naming the CLI default when blank', () => {
  for (const models of [null, '{not json', '{"models":"no"}', []]) {
    const catalog = new CodexModels({ home: home(models, 'model = "cli-model"\n[profiles.x]\nmodel = "other"\n') });
    assert.equal(catalog.resolve({ model: 'pinned', effort: 'high' }).model, 'pinned');
    assert.equal(catalog.resolve({}).model, 'cli-model');
    assert.equal(catalog.describe({ codexNormalModel: 'pinned' }).known, false);
    assert.deepEqual(catalog.describe({ codexNormalModel: 'pinned' }).notices, []);
  }
  assert.equal(new CodexModels({ home: home(null) }).resolve({}).model, null);
});

test('effort is clamped to a level the model lists', () => {
  assert.equal(clampEffort('xhigh', ['low', 'medium', 'high']), 'high');
  assert.equal(clampEffort('low', ['medium', 'high']), 'medium');
  assert.equal(clampEffort(null, LEVELS), 'medium');
  assert.equal(clampEffort('high', []), 'high');
  const narrow = entry('gpt-6.3-astra', 1, { supported_reasoning_levels: [{ effort: 'low' }] });
  assert.equal(new CodexModels({ home: home([narrow]) }).resolve({ effort: 'high' }).effort, 'low');
});

test('older pins are offered the newer model unless chosen since it appeared; blank is Auto', () => {
  const catalog = new CodexModels({ home: home() });
  const settings = config.normalize({ settings: { codexFastModel: 'gpt-6-luna', codexNormalModel: 'gpt-6.2-sol', codexPlannerModel: 'auto' } }).settings;
  assert.equal(settings.codexPlannerModel, '');
  assert.deepEqual(catalog.describe(settings).newer, [{ key: 'codexNormalModel', from: 'gpt-6.2-sol', to: 'gpt-6.3-astra' }]);
  assert.equal(settings.codexNormalModel, 'gpt-6.2-sol', 'a pin is never overwritten');
  catalog.noteChoice(settings, 'codexNormalModel');
  assert.deepEqual(catalog.describe(config.normalize({ settings }).settings).newer, []);
});

test('only CLI model errors count', () => {
  for (const text of [
    "The 'gpt-5.6-terra' model is not supported when using Codex with a ChatGPT account.",
    'The model `gpt-5.6-terra` does not exist or you do not have access to it.',
    '{"code":"model_not_found"}', 'unsupported model: x',
  ]) assert.equal(isModelError(text), true, text);
  for (const text of ['Error: file not found while loading the data model', 'stream disconnected', 'usage limit reached']) {
    assert.equal(isModelError(text), false, text);
  }
});

const REFUSAL = (model) => JSON.stringify({ type: 'turn.failed', error: { message: `The '${model}' model is not supported when using Codex with a ChatGPT account.` } });

function fakeRunner(refuse, commands) {
  return async (command) => {
    const model = command.match(/--model=(\S+)/)?.[1];
    commands.push(model);
    return refuse.includes(model)
      ? { code: 1, stdout: REFUSAL(model), stderr: '' }
      : { code: 0, stdout: JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 5, output_tokens: 7 } }), stderr: '' };
  };
}

const run = (catalog, runner) => runEngine({ engineId: 'codex', mode: 'fix', prompt: 'p', cwd: tmpdir(), codexModels: catalog, runner });

test('a refused model is retried once on the next best one', async () => {
  const commands = [];
  const res = await run(new CodexModels({ home: home() }), fakeRunner(['gpt-6.3-astra'], commands));
  assert.deepEqual(commands, ['gpt-6.3-astra', 'gpt-6.2-sol']);
  assert.equal(res.ok, true);
  assert.equal(res.model, 'gpt-6.2-sol');
  assert.equal(res.effort, 'medium');
  assert.deepEqual(res.fallback, { from: 'gpt-6.3-astra', to: 'gpt-6.2-sol' });
  assert.deepEqual(res.rejected.map((r) => r.model), ['gpt-6.3-astra']);
});

test('when the retry is refused too Codex stops being started until the list changes', async () => {
  const dir = home();
  const catalog = new CodexModels({ home: dir });
  const commands = [];
  const runner = fakeRunner(['gpt-6.3-astra', 'gpt-6.2-sol'], commands);
  assert.equal((await run(catalog, runner)).modelUnavailable, true);
  assert.equal((await run(catalog, runner)).modelUnavailable, true);
  assert.equal(commands.length, 2);
  fs.writeFileSync(path.join(dir, 'models_cache.json'), JSON.stringify({ models: [entry('gpt-7-nova', 1)] }));
  assert.equal((await run(catalog, runner)).ok, true);
});

test('Claude replies report the model that ran, not a subagent or side call', () => {
  const raw = [
    { type: 'system', subtype: 'init', model: 'claude-main' },
    { type: 'assistant', parent_tool_use_id: 't1', message: { model: 'claude-sub', content: [] } },
    { type: 'result', result: 'done', modelUsage: { 'claude-side': { outputTokens: 900 } }, usage: { output_tokens: 9 } },
  ].map(JSON.stringify).join('\n');
  assert.equal(parseEngineOutput('claude', raw).usage.model, 'claude-main');
});

test('model summary counts first-try merges, repair rounds and output per model', () => {
  const ledger = new UsageLedger(tmpdir());
  const run = (issue, stage, extra = {}) => ledger.record({ repo: 'a/b', issue, stage, engine: 'codex', model: 'gpt-6.3-astra', effort: 'medium', outcome: 'success', usage: { outputTokens: 10 }, ...extra });
  const merged = (issue) => ledger.recordOutcome({ repo: 'a/b', issue, outcome: 'merged' });
  run(1, 'fix'); run(1, 'review'); merged(1);
  run(2, 'fix'); run(2, 'retry'); run(2, 'fix', { ciRepair: true }); merged(2);
  run(3, 'fix');
  run(4, 'fix');
  run(5, 'fix', { outcome: 'failed', reason: 'model-unavailable' });
  assert.deepEqual(ledger.modelSummary({ failed: new Set(['a/b#3']) }), [{
    engine: 'codex', model: 'gpt-6.3-astra', runs: 7, outputTokens: 70, tickets: 3, mergedFirstTry: 1 / 3, averageRepairs: 2 / 3,
  }]);
  assert.equal(ledger.data.runs[0].effort, 'medium');
  assert.equal(ledger.ticket('a/b', 5).paidAttempts, 0);
});
