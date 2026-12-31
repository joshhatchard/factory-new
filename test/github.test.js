const test = require('node:test');
const assert = require('node:assert');
const { makeGh, logTail } = require('../src/main/github');

function ghWith(responses) {
  const seen = [];
  const gh = makeGh(async (args, opts) => {
    const path = args[5];
    seen.push({ args, input: opts.input });
    const r = responses(path, args, opts);
    return typeof r === 'string' ? { code: 0, stdout: r, stderr: '' } : r;
  });
  return { gh, seen };
}

test('api sends JSON bodies on stdin', async () => {
  const { gh, seen } = ghWith(() => '{"number":5}');
  const res = await gh.createIssue('o/r', { title: 't', body: 'b', labels: ['factory'] });
  assert.equal(res.number, 5);
  assert.deepEqual(seen[0].args.slice(0, 3), ['api', '-X', 'POST']);
  assert.deepEqual(JSON.parse(seen[0].input), { title: 't', body: 'b', labels: ['factory'] });
});

test('listIssues drops pull requests', async () => {
  const { gh } = ghWith(() => JSON.stringify([{ number: 1 }, { number: 2, pull_request: {} }]));
  assert.deepEqual((await gh.listIssues('o/r')).map((i) => i.number), [1]);
});

test('pullPaths requires a complete immutable comparison and includes both rename paths', async () => {
  const base = 'a'.repeat(40);
  const head = 'b'.repeat(40);
  const pr = { changed_files: 2, base: { sha: base }, head: { sha: head } };
  const files = [{ status: 'renamed', filename: 'docs/LICENSE', previous_filename: 'LICENSE' }, { status: 'modified', filename: 'src/app.js' }];
  const { gh, seen } = ghWith(() => JSON.stringify({ files }));
  assert.deepEqual(await gh.pullPaths('o/r', pr), ['docs/LICENSE', 'LICENSE', 'src/app.js']);
  assert.equal(seen[0].args[5], `repos/o/r/compare/${base}...${head}?per_page=1&page=1`);
  assert.equal(await gh.pullPaths('o/r', { ...pr, changed_files: 3 }), null);
  assert.equal(await gh.pullPaths('o/r', { ...pr, changed_files: 301 }), null);
  delete files[0].previous_filename;
  assert.equal(await gh.pullPaths('o/r', pr), null);
});

test('ensureLabels ignores labels that already exist', async () => {
  const { gh } = ghWith(() => ({ code: 1, stdout: '', stderr: 'gh: Validation Failed (HTTP 422)' }));
  await gh.ensureLabels('o/r', [{ name: 'factory', color: 'fff' }]);
});

test('errors carry the HTTP status', async () => {
  const { gh } = ghWith(() => ({ code: 1, stdout: '', stderr: 'gh: Not Found (HTTP 404)' }));
  await assert.rejects(gh.getIssue('o/r', 1), (e) => e.status === 404);
});

test('checksState combines check runs and statuses', async () => {
  const make = (runs, statuses) => ghWith((p) => (p.includes('check-runs') ? JSON.stringify({ check_runs: runs }) : JSON.stringify({ statuses }))).gh;
  assert.equal(await make([], []).checksState('o/r', 's'), 'none');
  assert.equal(await make([{ status: 'completed', conclusion: 'success' }], []).checksState('o/r', 's'), 'success');
  assert.equal(await make([{ status: 'in_progress' }], []).checksState('o/r', 's'), 'pending');
  assert.equal(await make([{ status: 'completed', conclusion: 'failure' }, { status: 'in_progress' }], []).checksState('o/r', 's'), 'failure');
  assert.equal(await make([], [{ state: 'error' }]).checksState('o/r', 's'), 'failure');
  assert.equal(await make([{ status: 'completed', conclusion: 'skipped' }], [{ state: 'success' }]).checksState('o/r', 's'), 'success');
});

test('checksState fails closed unless a real successful check is present', async () => {
  const make = (runs, statuses) => ghWith((p) => (p.includes('check-runs') ? JSON.stringify({ check_runs: runs }) : JSON.stringify({ statuses }))).gh;
  assert.equal(await make([{ status: 'completed', conclusion: 'neutral' }], []).checksState('o/r', 's'), 'pending');
  assert.equal(await make([{ status: 'completed', conclusion: 'skipped' }], []).checksState('o/r', 's'), 'pending');
  const { gh } = ghWith((p) => (p.includes('check-runs') ? '{}' : JSON.stringify({ statuses: [{ state: 'success' }] })));
  assert.equal(await gh.checksState('o/r', 's'), 'pending');
  const paged = ghWith((p) => (p.includes('check-runs') ? JSON.stringify({ total_count: 101, check_runs: [{ status: 'completed', conclusion: 'success' }] }) : JSON.stringify({ statuses: [] }))).gh;
  assert.equal(await paged.checksState('o/r', 's'), 'pending');
});

test('listIssues follows pages so an old full page cannot hide open work', async () => {
  const first = Array.from({ length: 100 }, (_, n) => ({ number: n + 1 }));
  const { gh, seen } = ghWith((p) => (p.includes('page=2') ? JSON.stringify([{ number: 101 }]) : JSON.stringify(first)));
  assert.deepEqual((await gh.listIssues('o/r')).map((i) => i.number), Array.from({ length: 101 }, (_, n) => n + 1));
  assert.ok(seen.some((call) => call.args[5].includes('page=2')));
});

test('uploadScreenshot creates the side branch when missing', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gh-')), 's.png');
  fs.writeFileSync(file, 'PNG');
  const { gh, seen } = ghWith((p, args) => {
    if (p === 'repos/o/r') return '{"default_branch":"main"}';
    if (p.endsWith('heads/factory-screenshots')) return { code: 1, stdout: '', stderr: 'Not Found (HTTP 404)' };
    if (p.endsWith('heads/main')) return '{"object":{"sha":"abc"}}';
    return '{}';
  });
  const url = await gh.uploadScreenshot('o/r', file, 's.png');
  assert.equal(url, 'https://github.com/o/r/blob/factory-screenshots/.factory/screens/s.png?raw=true');
  const put = seen.find((s) => s.args[5] === 'repos/o/r/contents/.factory/screens/s.png');
  assert.equal(JSON.parse(put.input).content, Buffer.from('PNG').toString('base64'));
  assert.ok(seen.some((s) => s.args[5] === 'repos/o/r/git/refs'));
});

test('logTail keeps failure lines and the end, without timestamps', () => {
  const log = ['2026-12-27T01:31:17.9Z setup', '2026-12-27T01:31:53.1Z     Error: expect(received).toBeLessThanOrEqual(expected)', ...Array(30).fill('2026-12-27T01:31:53.1Z noise'), '2026-12-27T01:31:53.2Z   1 failed'].join('\n');
  const t = logTail(log);
  assert.match(t, /^\s+Error: expect/m);
  assert.match(t, /1 failed/);
  assert.doesNotMatch(t, /2026-12-27T/);
});

test('mergePull falls back when squash merges are turned off', async () => {
  const methods = [];
  const { gh } = ghWith((p, args, opts) => {
    const m = JSON.parse(opts.input).merge_method;
    methods.push(m);
    return m === 'squash' ? { code: 1, stdout: '', stderr: 'gh: Squash merges are not allowed on this repository. (HTTP 405)' } : '{"merged":true}';
  });
  const res = await gh.mergePull('o/r', 3);
  assert.equal(res.merged, true);
  assert.deepEqual(methods, ['squash', 'merge']);
});

test('a required context missing from otherwise successful checks is waiting to start', async () => {
  const gh = makeGh(async (args) => {
    const endpoint = args.at(-1);
    const data = endpoint.includes('/check-runs?') ? {
      total_count: 1, check_runs: [{ name: 'Lint', status: 'completed', conclusion: 'success' }],
    } : endpoint.endsWith('/status') ? { total_count: 0, statuses: [] }
      : endpoint.includes('/rules/') ? [{ type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'Tests', integration_id: 15368 }] } }]
      : { name: 'main', protection: { required_status_checks: { contexts: ['Lint'] } } };
    return { code: 0, stdout: JSON.stringify(data), stderr: '' };
  });
  assert.deepEqual(await gh.checksState('o/r', 's', { details: true, base: 'main' }), {
    state: 'pending', notStarted: true, queuedAt: null,
  });
});
