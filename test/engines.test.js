const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const engines = require('../src/main/engines');
const { runEngine } = require('../src/main/engineRunner');
const { tmpdir } = require('./helpers');

const opts = { promptFile: '/tmp/p.md', outputFile: '/tmp/o.txt', screenshot: '/s/shot.png', addDirs: ['/s'] };

test('built-in engines are listed with draft support', () => {
  const l = engines.list();
  assert.deepEqual(l.map((e) => e.id), ['claude', 'codex', 'gemini', 'aider']);
  assert.equal(l.find((e) => e.id === 'aider').canDraft, false);
});

test('claude draft is read-only, fix accepts edits', () => {
  const d = engines.invocation('claude', 'draft', opts).command;
  assert.match(d, /^claude -p --allowedTools Read,Glob,Grep --add-dir \/s < \/tmp\/p\.md$/);
  const f = engines.invocation('claude', 'fix', opts).command;
  assert.match(f, /--permission-mode acceptEdits/);
  assert.match(f, /Edit/);
  assert.doesNotMatch(f, /dangerously/);
});

test('codex uses a read-only sandbox to draft and reads the output file', () => {
  const inv = engines.invocation('codex', 'draft', opts);
  assert.match(inv.command, /--sandbox read-only/);
  assert.match(inv.command, /--image=\/s\/shot\.png - < \/tmp\/p\.md$/);
  assert.equal(inv.outputFile, '/tmp/o.txt');
  assert.match(engines.invocation('codex', 'fix', opts).command, /^codex exec --full-auto/);
});

test('aider cannot draft', () => {
  assert.equal(engines.invocation('aider', 'draft', opts), null);
  assert.match(engines.invocation('aider', 'fix', opts).command, /--message-file \/tmp\/p\.md/);
});

test('custom engines get the prompt on stdin and env vars', () => {
  const custom = [{ id: 'mine', name: 'Mine', command: 'my-agent --go' }];
  const inv = engines.invocation('mine', 'fix', { ...opts, issue: 7, repo: 'o/r' }, custom);
  assert.equal(inv.command, 'my-agent --go < /tmp/p.md');
  assert.equal(inv.env.FACTORY_MODE, 'fix');
  assert.equal(inv.env.FACTORY_ISSUE, '7');
  assert.equal(inv.env.FACTORY_SCREENSHOT, '/s/shot.png');
  assert.ok(engines.list(custom).some((e) => e.id === 'mine'));
  assert.equal(engines.invocation('nope', 'fix', opts, custom), null);
});

test('custom engines cannot shadow built-ins', () => {
  const l = engines.list([{ id: 'claude', command: 'evil' }]);
  assert.equal(l.filter((e) => e.id === 'claude').length, 1);
  assert.equal(l.find((e) => e.id === 'claude').builtIn, true);
});

test('runEngine runs a real custom command and reads its output file', async () => {
  const dir = tmpdir();
  const custom = [{ id: 'echoer', command: 'cat > /dev/null; printf "%s" "{\\"title\\":\\"From file\\"}" > "$FACTORY_OUTPUT_FILE"; echo stdout-text' }];
  const res = await runEngine({ engineId: 'echoer', mode: 'draft', prompt: 'hello', cwd: dir, customEngines: custom, workDir: dir });
  assert.equal(res.ok, true);
  assert.equal(res.text, '{"title":"From file"}');
});

test('runEngine falls back to stdout and passes the prompt on stdin', async () => {
  const dir = tmpdir();
  const custom = [{ id: 'cat', command: 'cat' }];
  const res = await runEngine({ engineId: 'cat', mode: 'fix', prompt: 'the prompt', cwd: dir, customEngines: custom, workDir: dir });
  assert.equal(res.text.trim(), 'the prompt');
  assert.ok(fs.readdirSync(dir).some((f) => f.startsWith('prompt-')));
});

test('runEngine reports an engine that cannot do the mode', async () => {
  const res = await runEngine({ engineId: 'aider', mode: 'draft', prompt: 'x', cwd: tmpdir() });
  assert.equal(res.ok, false);
  assert.match(res.error, /can't draft/);
});
