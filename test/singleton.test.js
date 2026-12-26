const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { clearStaleLock, lockPid } = require('../src/main/singleton');
const { tmpdir } = require('./helpers');

function makeLock(dir, pid) {
  fs.symlinkSync(`my-mac.local-${pid}`, path.join(dir, 'SingletonLock'));
  fs.writeFileSync(path.join(dir, 'SingletonCookie'), '1');
}

test('reads the pid from the lock link', () => {
  const dir = tmpdir();
  makeLock(dir, 4242);
  assert.equal(lockPid(dir), 4242);
});

test('clears a lock whose process is gone', () => {
  const dir = tmpdir();
  makeLock(dir, 999999);
  assert.match(clearStaleLock(dir, { others: () => [] }), /cleared stale lock/);
  assert.equal(fs.existsSync(path.join(dir, 'SingletonCookie')), false);
  assert.throws(() => fs.lstatSync(path.join(dir, 'SingletonLock')));
});

test('keeps a lock held by a live process', () => {
  const dir = tmpdir();
  makeLock(dir, process.ppid);
  assert.match(clearStaleLock(dir, { others: () => [] }), /running process/);
  assert.ok(fs.lstatSync(path.join(dir, 'SingletonLock')));
});

test('keeps an unreadable lock while another Factory runs', () => {
  const dir = tmpdir();
  fs.symlinkSync('garbage', path.join(dir, 'SingletonLock'));
  assert.match(clearStaleLock(dir, { others: () => [123] }), /another Factory/);
  assert.ok(fs.lstatSync(path.join(dir, 'SingletonLock')));
});

test('no lock, nothing to do', () => {
  assert.equal(clearStaleLock(tmpdir(), { others: () => [] }), 'no lock');
});
