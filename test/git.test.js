const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const git = require('../src/main/git');
const { makeRepos } = require('./helpers');

test('parseRepoSlug handles ssh and https urls', () => {
  assert.equal(git.parseRepoSlug('git@github.com:joshhatchard/factory-new.git'), 'joshhatchard/factory-new');
  assert.equal(git.parseRepoSlug('https://github.com/joshhatchard/honix'), 'joshhatchard/honix');
  assert.equal(git.parseRepoSlug('https://github.com/a/b.git/'), 'a/b');
  assert.equal(git.parseRepoSlug('https://gitlab.com/a/b'), null);
  assert.equal(git.parseRepoSlug(''), null);
});

test('needsInstall only for root package files', () => {
  assert.equal(git.needsInstall(['src/a.js']), false);
  assert.equal(git.needsInstall(['src/a.js', 'package-lock.json']), true);
  assert.equal(git.needsInstall(['packages/x/package.json']), false);
});

test('checkForUpdate reports up-to-date', async () => {
  const r = makeRepos();
  const res = await git.checkForUpdate(r.local, 'main');
  assert.equal(res.status, 'up-to-date');
});

test('checkForUpdate pulls new commits and flags dependency changes', async () => {
  const r = makeRepos();
  r.commit('app.js', 'console.log(2)');
  let res = await git.checkForUpdate(r.local, 'main');
  assert.equal(res.status, 'updated');
  assert.deepEqual(res.changed, ['app.js']);
  assert.equal(res.needsInstall, false);
  assert.equal(fs.readFileSync(path.join(r.local, 'app.js'), 'utf8'), 'console.log(2)');

  r.commit('package.json', '{"name":"app","version":"2.0.0"}');
  res = await git.checkForUpdate(r.local, 'main');
  assert.equal(res.status, 'updated');
  assert.equal(res.needsInstall, true);
});

test('checkForUpdate leaves a folder with uncommitted changes alone', async () => {
  const r = makeRepos();
  r.commit('app.js', 'console.log(3)');
  fs.writeFileSync(path.join(r.local, 'app.js'), 'my local edit');
  const res = await git.checkForUpdate(r.local, 'main');
  assert.equal(res.status, 'skipped');
  assert.match(res.reason, /uncommitted/);
  assert.equal(fs.readFileSync(path.join(r.local, 'app.js'), 'utf8'), 'my local edit');
});

test('checkForUpdate ignores untracked files', async () => {
  const r = makeRepos();
  r.commit('app.js', 'console.log(4)');
  fs.writeFileSync(path.join(r.local, 'notes.txt'), 'scratch');
  const res = await git.checkForUpdate(r.local, 'main');
  assert.equal(res.status, 'updated');
});

test('checkForUpdate skips when on another branch', async () => {
  const r = makeRepos();
  r.git('checkout', '-qb', 'experiment');
  r.commit('app.js', 'console.log(5)');
  const res = await git.checkForUpdate(r.local, 'main');
  assert.equal(res.status, 'skipped');
  assert.match(res.reason, /experiment/);
});

test('checkForUpdate skips when local main has its own commits', async () => {
  const r = makeRepos();
  r.commit('app.js', 'console.log(6)');
  fs.writeFileSync(path.join(r.local, 'local.txt'), 'x');
  r.git('add', '-A');
  r.git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'local');
  const res = await git.checkForUpdate(r.local, 'main');
  assert.equal(res.status, 'skipped');
  assert.match(res.reason, /not on GitHub/);
});

test('checkForUpdate reports errors without throwing', async () => {
  const res = await git.checkForUpdate('/nonexistent-folder-xyz', 'main');
  assert.equal(res.status, 'error');
});

test('repoSlug reads the origin remote', async () => {
  const exec = async () => ({ code: 0, stdout: 'git@github.com:me/app.git\n', stderr: '' });
  assert.equal(await git.repoSlug('/x', exec), 'me/app');
});
