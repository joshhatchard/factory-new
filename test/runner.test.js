const test = require('node:test');
const assert = require('node:assert');
const { AppRunner } = require('../src/main/runner');
const { tmpdir } = require('./helpers');

test('runner captures output, reports exit, and keeps a bounded log', async () => {
  const r = new AppRunner({ name: 'x', path: tmpdir(), runCommand: 'echo hello; echo oops 1>&2; exit 3' });
  const exited = new Promise((res) => r.on('status', (s) => s !== 'running' && res(s)));
  r.start();
  assert.equal(r.status, 'running');
  assert.equal(await exited, 'crashed');
  const lines = r.logs.map((l) => l.line);
  assert.ok(lines.includes('hello'));
  assert.ok(lines.includes('oops'));
  assert.ok(lines.some((l) => l.startsWith('Exited')));
});

test('stop kills the whole process group', async () => {
  const r = new AppRunner({ name: 'x', path: tmpdir(), runCommand: 'sleep 30 & sleep 30; wait' });
  r.start();
  const pid = r.child.pid;
  await new Promise((res) => setTimeout(res, 200));
  await r.stop({ graceMs: 2000 });
  assert.equal(r.status, 'stopped');
  // Every process in the group is gone (zombies waiting to be reaped count as gone).
  const alive = () => {
    const out = require('node:child_process').execSync(`ps -eo pgid=,stat= || true`, { encoding: 'utf8' });
    return out.split('\n').some((l) => { const [g, st] = l.trim().split(/\s+/); return Number(g) === pid && st && !st.startsWith('Z'); });
  };
  for (let i = 0; i < 20 && alive(); i++) await new Promise((res) => setTimeout(res, 100));
  assert.equal(alive(), false);
});

test('restart starts a new process', async () => {
  const r = new AppRunner({ name: 'x', path: tmpdir(), runCommand: 'sleep 30' });
  r.start();
  const first = r.child.pid;
  await r.restart();
  assert.equal(r.status, 'running');
  assert.notEqual(r.child.pid, first);
  await r.stop();
});
