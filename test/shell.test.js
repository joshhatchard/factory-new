const test = require('node:test');
const assert = require('node:assert');
const { loadShellPath, run, shellQuote } = require('../src/main/shell');

test('loadShellPath merges the login shell PATH in front', async () => {
  const before = process.env.PATH;
  try {
    process.env.PATH = '/usr/bin:/bin';
    const ok = await loadShellPath(async () => ({ code: 0, stdout: 'motd noise\n__FACTORY_PATH__/Users/j/.nvm/bin:/opt/homebrew/bin:/usr/bin__FACTORY_PATH__', stderr: '' }));
    assert.equal(ok, true);
    assert.equal(process.env.PATH, '/Users/j/.nvm/bin:/opt/homebrew/bin:/usr/bin:/bin');
  } finally {
    process.env.PATH = before;
  }
});

test('loadShellPath leaves PATH alone when the shell gives nothing', async () => {
  const before = process.env.PATH;
  assert.equal(await loadShellPath(async () => ({ code: 1, stdout: '', stderr: 'boom' })), false);
  assert.equal(process.env.PATH, before);
});

test('shellQuote quotes only when needed', () => {
  assert.equal(shellQuote('/a/b.png'), '/a/b.png');
  assert.equal(shellQuote("it's here"), `'it'\\''s here'`);
});

test('a timed shell command fails even if the shell exits and a descendant keeps stdout open', { timeout: 5000 }, async () => {
  const result = await run("printf 'started\\n'; (sleep 2; printf 'survived\\n') & exit 0", { timeoutMs: 750 });
  assert.equal(result.code, 124);
  assert.equal(result.stdout, 'started\n');
  assert.match(result.stderr, /Timed out/);
});

test('aborting a shell command stops descendants that hold its pipes open', { timeout: 5000 }, async () => {
  const controller = new AbortController();
  const result = run("printf 'started\\n'; sleep 30 & wait", {
    signal: controller.signal,
    onLine: (line) => { if (line === 'started') controller.abort(); },
  });
  await assert.rejects(result, { name: 'AbortError' });
});
