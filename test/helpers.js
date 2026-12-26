const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function tmpdir(prefix = 'factory-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function sh(cwd, ...args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' },
  }).trim();
}

// A bare "GitHub" remote, a local app folder cloned from it, and a second
// clone ("cloud") that pushes new commits to main.
function makeRepos() {
  const root = tmpdir();
  const remote = path.join(root, 'remote.git');
  const local = path.join(root, 'local');
  const cloud = path.join(root, 'cloud');
  sh(root, 'init', '-q', '--bare', '-b', 'main', remote);
  sh(root, 'clone', '-q', remote, cloud);
  fs.writeFileSync(path.join(cloud, 'package.json'), '{"name":"app","scripts":{"dev":"node app.js"}}');
  fs.writeFileSync(path.join(cloud, 'app.js'), 'console.log(1)');
  sh(cloud, 'add', '-A');
  sh(cloud, 'commit', '-qm', 'init');
  sh(cloud, 'push', '-q', 'origin', 'HEAD:main');
  sh(root, 'clone', '-q', remote, local);
  const commit = (file, content, msg = 'change') => {
    fs.writeFileSync(path.join(cloud, file), content);
    sh(cloud, 'add', '-A');
    sh(cloud, 'commit', '-qm', msg);
    sh(cloud, 'push', '-q', 'origin', 'HEAD:main');
  };
  return { root, remote, local, cloud, commit, git: (...a) => sh(local, ...a) };
}

module.exports = { tmpdir, sh, makeRepos };
