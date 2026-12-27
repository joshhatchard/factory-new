const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { TicketService } = require('../src/main/ticketService');
const { tmpdir } = require('./helpers');

function fakeGh() {
  const calls = [];
  let n = 0;
  const issues = {};
  return {
    calls,
    issues,
    ensureLabels: async () => calls.push('labels'),
    uploadScreenshot: async (repo, file, name) => { calls.push(['upload', name]); return `https://github.com/${repo}/blob/factory-screenshots/.factory/screens/${name}?raw=true`; },
    createIssue: async (repo, f) => { n++; issues[n] = { number: n, ...f, labels: f.labels.map((name) => ({ name })) }; calls.push(['create', f]); return issues[n]; },
    updateIssue: async (repo, num, f) => { Object.assign(issues[num], f); calls.push(['update', f]); return issues[num]; },
    getIssue: async (repo, num) => issues[num],
    comment: async (repo, num, body) => calls.push(['comment', num, body]),
    setIssueLabels: async (repo, num, labels) => { issues[num].labels = labels.map((name) => ({ name })); calls.push(['labels', labels]); },
    listIssues: async () => Object.values(issues).map((i) => ({ updated_at: new Date().toISOString(), ...i, html_url: 'u' })),
    updatePull: async (repo, n, f) => calls.push(['updatePull', n, f]),
    api: async (p) => p.includes('/pulls?') ? [{ number: 55 }] : (p.includes('/comments') ? [{ body: 'Factory: Claude Code is working' }, { body: 'GitHub checks still fail on PR #3.\n\nWhat you can do: click **Try again**' }] : []),
  };
}

function setup({ autoApprove = false, draftText = '{"title":"Fix the export button","problem":"It is cut off","acceptance":["Visible"]}', ok = true } = {}) {
  const dataDir = tmpdir();
  const cfg = { apps: [{ id: 'a', name: 'Variant', path: dataDir, repo: 'josh/variant', engine: null }], settings: { autoApprove, defaultEngine: 'claude', customEngines: [] } };
  const gh = fakeGh();
  const runs = [];
  const svc = new TicketService({
    getConfig: () => cfg,
    gh,
    dataDir,
    runEngineFn: async (o) => { runs.push(o); return { ok, text: draftText }; },
    installedFn: async () => ({ claude: true, codex: false, gemini: false, aider: false }),
  });
  return { svc, gh, runs, dataDir, cfg };
}

test('files a raw issue, drafts it, then waits for approval when auto-approve is off', async () => {
  const { svc, gh, runs, dataDir } = setup();
  const shot = path.join(dataDir, 'cap.png');
  fs.writeFileSync(shot, 'png');
  const issue = await svc.file({ appId: 'a', comment: 'export is cut off', screenshotPath: shot });
  const create = gh.calls.find((c) => c[0] === 'create')[1];
  assert.deepEqual(create.labels, ['factory', 'factory:drafting']);
  assert.match(create.body, /Screenshot/);
  assert.equal(runs[0].engineId, 'claude');
  assert.equal(runs[0].mode, 'draft');
  assert.equal(issue.title, 'Fix the export button');
  assert.deepEqual(issue.labels, ['factory', 'factory:draft']);
  assert.match(issue.body, /It is cut off/);
  assert.equal(svc.issues.a.items[0].state, 'draft');
  assert.ok(svc.localScreenshot(issue));
});

test('auto-approve sends the ticket straight to the queue', async () => {
  const { svc } = setup({ autoApprove: true });
  const issue = await svc.file({ appId: 'a', comment: 'make it blue' });
  assert.deepEqual(issue.labels, ['factory', 'factory:approved']);
});

test('identical concurrent intake creates one issue', async () => {
  const { svc, gh } = setup();
  const [first, second] = await Promise.all([
    svc.file({ appId: 'a', comment: 'same feedback' }),
    svc.file({ appId: 'a', comment: ' same   feedback ' }),
  ]);
  assert.equal(first.number, second.number);
  assert.equal(gh.calls.filter((call) => call[0] === 'create').length, 1);
});

test('keeps the raw comment when drafting fails', async () => {
  const { svc } = setup({ ok: false });
  const issue = await svc.file({ appId: 'a', comment: 'make it blue' });
  assert.equal(issue.title, 'Make it blue');
  assert.deepEqual(issue.labels, ['factory', 'factory:draft']);
});

test('persisted intake spend blocks another paid drafting invocation', async () => {
  const { svc, cfg, runs } = setup();
  cfg.settings.ticketOutputBudget = 10;
  svc.ledger.record({ repo: 'josh/variant', issue: 99, stage: 'review', attempt: 1, engine: 'claude', usage: { outputTokens: 10 } });
  assert.equal(await svc.writeUp(cfg.apps[0], 'make it blue', null, 99), null);
  assert.equal(runs.length, 0);
});

test('refuses without a repo or comment', async () => {
  const { svc, cfg } = setup();
  await assert.rejects(svc.file({ appId: 'a', comment: '  ' }), /comment/);
  cfg.apps[0].repo = null;
  await assert.rejects(svc.file({ appId: 'a', comment: 'x' }), /no GitHub repo/);
});

test('approve and engine choice change labels only', async () => {
  const { svc, gh } = setup();
  const issue = await svc.file({ appId: 'a', comment: 'x' });
  await svc.setEngine('a', issue.number, 'codex');
  await svc.approve('a', issue.number);
  const names = gh.issues[issue.number].labels.map((l) => l.name).sort();
  assert.deepEqual(names, ['engine:codex', 'factory', 'factory:approved']);
});

test('an explicit app engine never falls back for intake', async () => {
  const { svc, cfg } = setup();
  cfg.apps[0].engine = 'aider';
  assert.equal(await svc.draftEngine(cfg.apps[0]), null);
});

test('intake alternate is opt-in and never replaces a usable explicit engine', async () => {
  const { svc, cfg } = setup();
  svc.installedFn = async () => ({ claude: false, codex: true, gemini: false, aider: false });
  svc.installedCache = null;
  cfg.settings.defaultEngine = 'claude';
  assert.equal(await svc.draftEngine(cfg.apps[0]), null);
  cfg.settings.allowAlternateEngine = true;
  assert.equal(await svc.draftEngine(cfg.apps[0]), 'codex');
  cfg.apps[0].engine = 'claude';
  assert.equal(await svc.draftEngine(cfg.apps[0]), null);
});

test('needs-help tickets carry the latest Factory reason', async () => {
  const { svc, gh } = setup();
  const issue = await svc.file({ appId: 'a', comment: 'x' });
  gh.issues[issue.number].labels = [{ name: 'factory' }, { name: 'factory:needs-help' }];
  await svc.refresh('a');
  assert.match(svc.issues.a.items[0].reason, /still fail/);
});

test('a ticket stuck writing up for a while becomes a draft', async () => {
  const { svc, gh } = setup();
  const issue = await svc.file({ appId: 'a', comment: 'x' });
  gh.issues[issue.number].labels = [{ name: 'factory' }, { name: 'factory:drafting' }];
  gh.issues[issue.number].updated_at = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  await svc.refresh('a');
  assert.equal(svc.issues.a.items[0].state, 'draft');
  assert.deepEqual(gh.issues[issue.number].labels.map((l) => l.name), ['factory', 'factory:draft']);
});

test('tidy rewrites title and body from the original words and renames the PR', async () => {
  const { svc, gh, runs } = setup({ ok: false });
  const issue = await svc.file({ appId: 'a', comment: 'um so the export thing is cut off' });
  assert.equal(issue.title, 'The export thing is cut off'); // tidy fallback when drafting fails
  svc.runEngine = async (o) => { runs.push(o); return { ok: true, text: '{"title":"Fix export button cut off","problem":"Cut off","acceptance":["Visible"]}' }; };
  await svc.tidy('a', issue.number);
  assert.equal(gh.issues[issue.number].title, 'Fix export button cut off');
  assert.match(gh.issues[issue.number].body, /> um so the export thing is cut off/);
  assert.match(runs[runs.length - 1].prompt, /um so the export thing is cut off/);
  assert.deepEqual(gh.calls.find((c) => c[0] === 'updatePull'), ['updatePull', 55, { title: 'Fix export button cut off' }]);
});

test('a large ticket is split into smaller approved tickets', async () => {
  const { svc, gh } = setup({ autoApprove: true, draftText: JSON.stringify({ title: 'Add canvas editing tools', problem: 'p', size: 'large', parts: [{ title: 'Add copy and paste', problem: 'a' }, { title: 'Add shape tool', problem: 'b' }] }) });
  const parent = await svc.file({ appId: 'a', comment: 'copy paste and shapes and text' });
  assert.deepEqual(parent.labels.sort(), ['factory', 'factory:split', 'size:large'].sort());
  const kids = Object.values(gh.issues).filter((i) => i.number !== parent.number);
  assert.deepEqual(kids.map((k) => k.title), ['Add copy and paste', 'Add shape tool']);
  assert.ok(kids.every((k) => k.labels.map((l) => l.name).includes('factory:approved')));
  assert.match(kids[0].body, new RegExp(`^Part of #${parent.number}`));
  assert.match(gh.calls.find((c) => c[0] === 'comment')[2], /split this into smaller tickets/);
});

test('ticket size is labelled', async () => {
  const { svc } = setup({ draftText: '{"title":"Fix typo in header","size":"small"}' });
  const issue = await svc.file({ appId: 'a', comment: 'typo' });
  assert.ok(issue.labels.includes('size:small'));
});
