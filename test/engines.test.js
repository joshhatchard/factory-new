const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const engines = require('../src/main/engines');
const { runEngine } = require('../src/main/engineRunner');
const { tmpdir } = require('./helpers');
// Never read this Mac's real Codex model list.
process.env.CODEX_HOME = require('node:path').join(__dirname, 'no-codex-home');

const opts = { promptFile: '/tmp/p.md', outputFile: '/tmp/o.txt', screenshot: '/s/shot.png', addDirs: ['/s'] };

test('built-in engines are listed with draft support', () => {
  const l = engines.list();
  assert.deepEqual(l.map((e) => e.id), ['claude', 'codex', 'gemini', 'aider']);
  assert.equal(l.find((e) => e.id === 'aider').canDraft, false);
});

test('claude draft is read-only, honors its model, and fix accepts edits', () => {
  const d = engines.invocation('claude', 'draft', { ...opts, model: 'sonnet' }).command;
  assert.match(d, /^claude -p --output-format stream-json --verbose --model sonnet --allowedTools Read,Glob,Grep --add-dir \/s < \/tmp\/p\.md$/);
  assert.match(d, /--model sonnet/);
  const f = engines.invocation('claude', 'fix', opts).command;
  assert.match(f, /--permission-mode acceptEdits/);
  assert.match(f, /Edit/);
  assert.doesNotMatch(f, /dangerously/);
});

test('built-in agents request structured output and resume only an owned worker session', () => {
  const session = '11111111-1111-4111-8111-111111111111';
  const claude = engines.invocation('claude', 'fix', { ...opts, sessionId: session }).command;
  assert.match(claude, /--output-format stream-json --verbose/);
  assert.match(claude, new RegExp(`--resume ${session}`));
  const codex = engines.invocation('codex', 'fix', { ...opts, sessionId: session }).command;
  assert.match(codex, new RegExp(`^codex exec --sandbox workspace-write resume ${session} --json`));
  assert.doesNotMatch(engines.invocation('codex', 'fix', { ...opts, sessionId: 'review-2' }).command, /resume review-2/);
});

test('codex uses a read-only sandbox to draft and reads the output file', () => {
  const inv = engines.invocation('codex', 'draft', opts);
  assert.match(inv.command, /--sandbox read-only/);
  assert.match(inv.command, /--image=\/s\/shot\.png - < \/tmp\/p\.md$/);
  assert.equal(inv.outputFile, '/tmp/o.txt');
  const fix = engines.invocation('codex', 'fix', opts).command;
  assert.match(fix, /^codex exec --sandbox workspace-write --json/);
  assert.doesNotMatch(fix, /--full-auto/);
});

test('Codex model override is optional and shell-quoted for planning and fixing', () => {
  for (const mode of ['draft', 'fix']) {
    assert.doesNotMatch(engines.invocation('codex', mode, opts).command, /--model/);
    assert.doesNotMatch(engines.invocation('codex', mode, { ...opts, model: '  ' }).command, /--model/);
    assert.match(engines.invocation('codex', mode, { ...opts, model: 'custom model' }).command, / --model='custom model' /);
  }
});

test('codex resume uses workspace-write before the session id and passes the model', () => {
  const session = '11111111-1111-4111-8111-111111111111';
  const command = engines.invocation('codex', 'fix', { ...opts, sessionId: session, model: 'custom-model' }).command;
  assert.match(command, new RegExp(`^codex exec --sandbox workspace-write resume ${session} --json --model=custom-model `));
});

test('runEngine carries the Codex model and effort into the actual final command', async () => {
  let command = '';
  await runEngine({ engineId: 'codex', mode: 'fix', prompt: 'private prompt', cwd: tmpdir(), model: 'custom-model', effort: 'high', runner: async (value) => {
    command = value;
    return { code: 0, stdout: '{"type":"item.completed","item":{"type":"agent_message","text":"done"}}', stderr: '' };
  } });
  assert.match(command, /model_reasoning_effort=high/);
  assert.match(command, / --model=custom-model /);
});

test('runEngine uses private unique files, removes them, and does not forward JSON events', async () => {
  const dir = tmpdir(); const lines = []; let promptFile = ''; let replyFile = '';
  await runEngine({ engineId: 'echoer', mode: 'draft', prompt: 'private prompt', cwd: dir,
    customEngines: [{ id: 'echoer', command: 'true' }], workDir: dir,
    onLine: (line) => lines.push(line), runner: async (command, opts) => {
      promptFile = opts.env.FACTORY_PROMPT_FILE; replyFile = opts.env.FACTORY_OUTPUT_FILE;
      opts.onLine('{"type":"tool.call","input":"private prompt"}');
      return { code: 0, stdout: '', stderr: '' };
    },
  });
  assert.notEqual(path.dirname(promptFile), dir);
  assert.equal(fs.existsSync(promptFile), false);
  assert.equal(fs.existsSync(replyFile), false);
  assert.equal(lines.some((line) => line.includes('private prompt') || line.includes('tool.call')), false);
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
  assert.ok(!fs.readdirSync(dir).some((f) => f.startsWith('factory-engine-')));
});

test('runEngine reports an engine that cannot do the mode', async () => {
  const res = await runEngine({ engineId: 'aider', mode: 'draft', prompt: 'x', cwd: tmpdir() });
  assert.equal(res.ok, false);
  assert.match(res.error, /can't draft/);
});
