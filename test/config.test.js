const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const config = require('../src/main/config');
const { tmpdir } = require('./helpers');

test('load returns defaults when the file is missing or broken', () => {
  const cfg = config.load('/nope/config.json');
  assert.deepEqual(cfg.apps, []);
  assert.equal(cfg.settings.autoApprove, false);
  assert.equal(cfg.settings.autoMerge, true);
});

test('save then load round-trips and fills app defaults', () => {
  const file = path.join(tmpdir(), 'sub', 'config.json');
  const cfg = config.defaults();
  cfg.apps.push(config.normalizeApp({ path: '/Users/josh/Desktop/variant' }));
  cfg.settings.autoMerge = true;
  config.save(file, cfg);
  const back = config.load(file);
  assert.equal(back.apps[0].name, 'variant');
  assert.equal(back.apps[0].runCommand, 'npm run dev');
  assert.equal(back.apps[0].branch, 'main');
  assert.equal(back.selectedAppId, back.apps[0].id);
  assert.equal(back.settings.autoMerge, true);
});

test('pollSeconds has a floor', () => {
  assert.equal(config.normalize({ settings: { pollSeconds: 1 } }).settings.pollSeconds, 15);
  assert.equal(config.normalize({ settings: { pollSeconds: 'x' } }).settings.pollSeconds, 60);
});

test('manual engine capacity persists per engine and accepts unknown', () => {
  const settings = config.normalize({ settings: { engineRemainingPercent: { claude: 23, codex: '', bad: 'nope' } } }).settings;
  assert.equal(settings.engineRemainingPercent.claude, 23);
  assert.equal(settings.engineRemainingPercent.codex, '');
  assert.equal(settings.engineRemainingPercent.bad, '');
});

test('guessRunCommand prefers local, then dev, then start', () => {
  assert.equal(config.guessRunCommand({ scripts: { dev: 'x', local: 'y' } }), 'npm run local');
  assert.equal(config.guessRunCommand({ scripts: { dev: 'x', start: 'y' } }), 'npm run dev');
  assert.equal(config.guessRunCommand({ scripts: { start: 'y' } }), 'npm start');
  assert.equal(config.guessRunCommand(null), 'npm run dev');
});

test('the old clashing shortcut moves to the new default', () => {
  assert.equal(config.normalize({ settings: { shortcut: 'CommandOrControl+Shift+.' } }).settings.shortcut, 'Control+Alt+F');
  assert.equal(config.normalize({ settings: { shortcut: 'Command+Shift+K' } }).settings.shortcut, 'Command+Shift+K');
  assert.equal(config.defaults().settings.shortcut, 'Control+Alt+F');
});

test('prettyShortcut shows Mac symbols', () => {
  assert.equal(config.prettyShortcut('Control+Alt+F', true), '⌃⌥F');
  assert.equal(config.prettyShortcut('Command+Shift+K', true), '⌘⇧K');
  assert.equal(config.prettyShortcut('Control+Alt+F', false), 'Ctrl+Alt+F');
});
