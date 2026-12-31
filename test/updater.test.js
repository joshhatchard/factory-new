const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { eligibleRevision, stage } = require('../src/main/updater');
const { STAMP } = require('../src/update/mac');
const { swap } = require('../src/update/transaction');

const installed = 'a'.repeat(40);
const revision = 'b'.repeat(40);
const repo = { full_name: 'joshhatchard/factory-new' };

function evidence(run = {}, job = {}, comparison = {}) {
  const responses = [
    ['git/ref/heads/main', { ref: 'refs/heads/main', object: { type: 'commit', sha: revision } }],
    [`compare/${installed}...${revision}?per_page=1`, { status: 'ahead', merge_base_commit: { sha: installed }, ...comparison }],
    [`actions/workflows/ci.yml/runs?branch=main&event=push&head_sha=${revision}&per_page=1`, {
      workflow_runs: [{
        id: 10, run_attempt: 2, path: '.github/workflows/ci.yml', head_sha: revision, head_branch: 'main',
        event: 'push', repository: repo, head_repository: repo, status: 'completed', conclusion: 'success', ...run,
      }],
    }],
    ['actions/runs/10/attempts/2/jobs?per_page=100', {
      total_count: 1, jobs: [{ name: 'test', head_sha: revision, status: 'completed', conclusion: 'success', ...job }],
    }],
  ];
  return async (endpoint) => {
    const [suffix, response] = responses.shift();
    assert.equal(endpoint, `repos/${repo.full_name}/${suffix}`);
    return response;
  };
}

test('requires the canonical main push workflow and exact successful test job', async () => {
  assert.equal(await eligibleRevision(installed, evidence()), revision);
  for (const run of [
    { event: 'pull_request' }, { head_sha: installed }, { status: 'queued' }, { conclusion: 'failure' },
    { head_repository: { full_name: 'fork/factory-new' } }, { path: '.github/workflows/unrelated.yml' },
  ]) await assert.rejects(eligibleRevision(installed, evidence(run)), /successful CI push/);
  for (const job of [{ conclusion: 'skipped' }, { name: 'other' }, { head_sha: installed }]) {
    await assert.rejects(eligibleRevision(installed, evidence({}, job)), /required CI test job/);
  }
  await assert.rejects(eligibleRevision(installed, evidence({}, {}, { status: 'diverged' })), /ancestor/);
  await assert.rejects(eligibleRevision(installed, async () => { throw new Error('offline'); }), /offline/);
});

for (const outcome of ['acknowledge', 'timeout', 'commit failure', 'invalid signature']) {
  test(`isolated update integration: ${outcome}`, async (t) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'factory-update-test-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const workspace = path.join(root, 'stage');
    const destination = path.join(root, 'Factory.app');
    const built = path.join(root, 'Built.app');
    const dataFile = path.join(root, 'data.json');
    for (const bundle of [destination, built]) await fs.mkdir(path.dirname(path.join(bundle, STAMP)), { recursive: true });
    await fs.mkdir(workspace);
    await fs.writeFile(path.join(destination, STAMP), installed);
    await fs.writeFile(dataFile, 'preserved');
    const cert = Buffer.from('fixture certificate');
    const verify = async (_old, candidate, sha) => {
      assert.equal((await fs.readFile(path.join(candidate, STAMP), 'utf8')).trim(), sha);
      assert.equal(await fs.readFile(path.join(candidate, 'fixture-signature'), 'utf8'), cert.toString());
    };
    await stage({
      revision, root, workspace, destination,
      buildBundle: async (sha) => { assert.equal(sha, revision); return built; },
      copy: (from, to) => fs.cp(from, to, { recursive: true }),
      readCertificate: async () => cert,
      signBundle: async (candidate, identity) => {
        assert.match(identity, /^[A-F0-9]{40}$/);
        await fs.writeFile(path.join(candidate, 'fixture-signature'), cert);
      },
      verify,
    });
    assert.equal(await fs.readFile(path.join(destination, STAMP), 'utf8'), installed);
    if (outcome === 'invalid signature') await fs.rm(path.join(workspace, 'Candidate.app', 'fixture-signature'));
    let launched = false;
    const result = await swap({
      workspace, destination, revision, verify, ackMs: outcome === 'timeout' ? 300 : 5000,
      commit: async () => { if (outcome === 'commit failure') throw new Error('fixture receipt failure'); },
      launch: async (bundle, handoff) => {
        launched = true;
        assert.equal(bundle, destination);
        const child = spawn(process.execPath, ['-e', `
          const fs = require('node:fs');
          if (fs.readFileSync(process.argv[1], 'utf8').trim() !== process.argv[2]) process.exit(3);
          if (process.argv[3] !== 'timeout') fs.writeFileSync(process.argv[4], '');
          setInterval(() => {}, 1000);
        `, path.join(bundle, STAMP), revision, outcome, path.join(handoff, 'ack')], { stdio: 'ignore' });
        const exited = once(child, 'exit');
        t.after(async () => { child.kill(); await exited; });
        return {
          alive: () => child.exitCode === null && child.signalCode === null,
          stop: async () => { child.kill(); await exited; },
          release: () => {},
        };
      },
    });
    assert.equal(launched, outcome !== 'invalid signature');
    assert.equal(await fs.readFile(dataFile, 'utf8'), 'preserved');
    if (outcome === 'acknowledge') {
      assert.equal((await fs.readFile(path.join(destination, STAMP), 'utf8')).trim(), revision);
      assert.equal(await fs.readFile(path.join(result.backup, STAMP), 'utf8'), installed);
    } else {
      assert.equal(result.blocked, true);
      assert.equal(await fs.readFile(path.join(destination, STAMP), 'utf8'), installed);
    }
  });
}

test('managed app waits clear as apps stop, then the update proceeds automatically', () => {
  const { updateWait } = require('../src/main/updater');
  assert.match(updateWait('available', ['Notes', 'Timer'], true).headline, /Notes, Timer/);
  assert.match(updateWait('available', ['Notes'], true).detail, /Stop the running managed apps/);
  assert.match(updateWait('available', [], true).detail, /checks again automatically/);
  assert.match(updateWait('staged', [], false).headline, /jobs to finish/);
  assert.match(updateWait('staged', [], true).headline, /preparing to install/);
  assert.equal(updateWait(null, [], true), null);
});
