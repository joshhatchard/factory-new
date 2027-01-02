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
    getIssue: async (repo, num) => { calls.push(['get', num]); return issues[num]; },
    comment: async (repo, num, body) => calls.push(['comment', num, body]),
    setIssueLabels: async (repo, num, labels) => { issues[num].labels = labels.map((name) => ({ name })); calls.push(['labels', labels]); },
    listIssues: async (repo, label, state = 'open') => {
      calls.push(['list', repo, label, state]);
      return Object.values(issues)
        .filter((i) => (state === 'all' || (i.state || 'open') === state) && i.labels.some((l) => (l.name || l) === label))
        .map((i) => ({ state: 'open', updated_at: new Date().toISOString(), ...i, html_url: 'u' }));
    },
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

const { originalComment, readMeta } = require('../src/main/tickets');
const { fixPrompt, reviewPrompt } = require('../src/main/fixer');
const { stateOf, sizeOf } = require('../src/main/labels');
const requests = 'Fix paste, make the sidebar blue, add export';
const unrelated = {
  title: 'Fix paste and update the sidebar and export',
  problem: requests,
  size: 'small',
  parts: [
    { title: 'Fix paste', problem: 'Make paste work', size: 'small' },
    { title: 'Make the sidebar blue', problem: 'Change the sidebar colour' },
    { title: 'Add export', problem: 'Export the project', size: 'large' },
  ],
};

test('a transient child label failure is retried while filing', async () => {
  const { svc, gh } = setup({ autoApprove: true, draftText: JSON.stringify(unrelated) });
  const setLabels = gh.setIssueLabels;
  let attempts = 0;
  gh.setIssueLabels = async (repo, number, names) => {
    if (number === 2 && ++attempts === 1) throw new Error('Temporary label failure');
    await setLabels(repo, number, names);
  };
  await svc.file({ appId: 'a', comment: requests });
  assert.equal(attempts, 2);
  assert.equal(stateOf(gh.issues[2].labels), 'approved');
  assert.equal(svc.issues.a.items.find((item) => item.number === 2)?.state, 'approved');
});

test('a new service recovers a failed split child with its original draft state and size', async () => {
  const { svc, gh, cfg, dataDir } = setup({ draftText: JSON.stringify(unrelated) });
  const setLabels = gh.setIssueLabels;
  let attempts = 0;
  gh.setIssueLabels = async (repo, number, names) => {
    if (number === 2) {
      attempts++;
      throw new Error('Persistent label failure');
    }
    await setLabels(repo, number, names);
  };
  await svc.file({ appId: 'a', comment: requests });
  assert.ok(attempts >= 2 && attempts <= 4);
  assert.deepEqual(gh.issues[2].labels, []);
  assert.ok(!svc.issues.a.items.some((item) => item.number === 2));

  cfg.settings.autoApprove = true;
  gh.setIssueLabels = setLabels;
  const restarted = new TicketService({ getConfig: () => cfg, gh, dataDir });
  gh.calls.length = 0;
  await Promise.all([restarted.refresh('a'), restarted.refresh('a')]);
  assert.equal(gh.calls.filter((call) => call[0] === 'labels').length, 1);
  assert.equal(restarted.issues.a.items.find((item) => item.number === 2)?.state, 'draft');
  assert.equal(sizeOf(gh.issues[2].labels), 'small');
  gh.calls.length = 0;
  await restarted.refresh('a');
  assert.deepEqual(gh.calls, [['list', 'josh/variant', 'factory', 'all']]);
});

test('refresh after an interrupted split leaves closed and manually labelled children alone', async () => {
  const { svc, gh, cfg, dataDir } = setup({ autoApprove: true, draftText: JSON.stringify(unrelated) });
  const update = gh.updateIssue;
  gh.updateIssue = async (repo, number, fields) => {
    await update(repo, number, fields);
    if (stateOf(fields.labels) === 'split') throw new Error('Interrupted after updating parent');
  };
  await assert.rejects(svc.file({ appId: 'a', comment: requests }), /Interrupted/);
  assert.deepEqual(gh.issues[4].labels, []);
  gh.issues[2].state = 'closed';
  gh.issues[3].labels = [{ name: 'manual' }];

  const restarted = new TicketService({ getConfig: () => cfg, gh, dataDir });
  gh.calls.length = 0;
  await restarted.refresh('a');
  assert.deepEqual(gh.issues[2].labels, []);
  assert.deepEqual(gh.issues[3].labels, [{ name: 'manual' }]);
  assert.equal(stateOf(gh.issues[4].labels), 'approved');
  assert.equal(sizeOf(gh.issues[4].labels), 'large');
  assert.equal(gh.calls.filter((call) => call[0] === 'labels').length, 1);
  gh.calls.length = 0;
  await restarted.refresh('a');
  assert.deepEqual(gh.calls, [['list', 'josh/variant', 'factory', 'all']]);
});

test('refresh leaves announced children alone if the parent was never marked split', async () => {
  const { svc, gh, cfg, dataDir } = setup({ autoApprove: true, draftText: JSON.stringify(unrelated) });
  gh.updateIssue = async () => { throw new Error('Parent update failed'); };
  await assert.rejects(svc.file({ appId: 'a', comment: requests }), /Parent update failed/);
  assert.ok(gh.calls.some((call) => call[0] === 'comment'));
  const restarted = new TicketService({ getConfig: () => cfg, gh, dataDir });
  gh.calls.length = 0;
  await restarted.refresh('a');
  assert.deepEqual(gh.calls, [['list', 'josh/variant', 'factory', 'all']]);
  assert.deepEqual(gh.issues[2].labels, []);
});

test('short unrelated requests split at any size, retain context and deduplicate to the parent', async () => {
  const { svc, gh, runs, dataDir } = setup({ draftText: JSON.stringify(unrelated) });
  const screenshotPath = path.join(dataDir, 'shot.png');
  fs.writeFileSync(screenshotPath, 'shot');
  const parent = await svc.file({ appId: 'a', comment: requests, screenshotPath });
  assert.match(runs[0].prompt, /Do not read the code/);
  assert.match(runs[0].prompt, /unrelated requests.*any size/i);
  const children = Object.values(gh.issues).filter((i) => i.number !== parent.number);
  assert.equal(stateOf(parent.labels), 'split');
  assert.deepEqual(children.map((child) => sizeOf(child.labels)), ['small', 'medium', 'large']);
  for (const child of children) {
    assert.match(child.body, /Only this part is in scope. The rest is handled in other tickets./);
    assert.equal(originalComment(child.body), requests);
    assert.ok(readMeta(child.body).screenshot);
    assert.equal(fs.readFileSync(svc.localScreenshot(child), 'utf8'), 'shot');
    assert.match(fixPrompt({ issue: child, checks: [] }), /Only this part is in scope/);
    assert.match(reviewPrompt({ issue: child }), /Only this part is in scope/);
  }
  const listIssues = gh.listIssues;
  gh.listIssues = async (...args) => (await listIssues(...args)).reverse();
  const duplicate = await svc.file({ appId: 'a', comment: requests });
  assert.equal(duplicate.number, parent.number);
  assert.equal(Object.keys(gh.issues).length, 4);
  const paste = children[0];
  svc.runEngine = async (o) => {
    runs.push(o);
    return { ok: true, text: JSON.stringify({ ...unrelated, title: 'Repair paste', problem: 'Paste should work' }) };
  };
  await svc.tidy('a', paste.number);
  assert.match(runs.at(-1).prompt, /Make paste work/);
  assert.doesNotMatch(runs.at(-1).prompt, /make the sidebar blue|add export/i);
  assert.match(paste.body, /^Part of #1\./);
  assert.match(paste.body, /Only this part is in scope/);
  assert.match(paste.body, /Paste should work/);
  assert.equal(originalComment(paste.body), requests);
  assert.ok(svc.localScreenshot(paste));
  assert.equal(Object.keys(gh.issues).length, 4);
});

test('a single small request and an oversized split both stay as full tickets', async () => {
  for (const parts of [unrelated.parts.slice(0, 1), [...unrelated.parts, { title: 'Fourth', problem: 'Fix the menu' }, { title: 'Fifth', problem: 'Change the title' }]]) {
    const comment = parts.length === 1 ? 'Fix paste' : requests + ', fix the menu, change the title';
    const { svc, gh } = setup({ draftText: JSON.stringify({ ...unrelated, problem: parts[0].problem, parts }) });
    const parent = await svc.file({ appId: 'a', comment });
    assert.equal(Object.keys(gh.issues).length, 1);
    assert.equal(stateOf(parent.labels), 'draft');
    assert.equal(originalComment(parent.body), comment);
    if (parts.length > 4) assert.ok(parent.body.includes(`## What to change\n\n${comment}`));
  }
});

test('partial child creation leaves only the full parent runnable', async () => {
  const { svc, gh } = setup({ autoApprove: true, draftText: JSON.stringify({ ...unrelated, size: 'large', problem: 'Only paste' }) });
  const create = gh.createIssue;
  gh.createIssue = async (repo, fields) => {
    if (fields.title === unrelated.parts[1].title) {
      await create(repo, fields); // GitHub may create the child before the response is lost.
      throw new Error('Lost response');
    }
    return create(repo, fields);
  };
  const parent = await svc.file({ appId: 'a', comment: requests });
  assert.equal(stateOf(parent.labels), 'approved');
  assert.match(parent.body, /## What to change\n\nFix paste, make the sidebar blue, add export/);
  assert.deepEqual(Object.values(gh.issues).filter((issue) => stateOf(issue.labels) === 'approved').map((issue) => issue.number), [parent.number]);
  assert.equal((await svc.file({ appId: 'a', comment: requests })).number, parent.number);
});

test('a submitted ticket stays visible in its app while Codex is occupied and when work starts', async () => {
  const { Fixer } = require('../src/main/fixer');
  const { svc, gh, cfg, dataDir } = setup({ autoApprove: true });
  const app = { ...cfg.apps[0], id: 'b', name: 'Factory', repo: 'josh/factory', engine: 'codex' };
  cfg.apps.push(app);
  svc.installedFn = async () => ({ codex: true });
  const listIssues = gh.listIssues;
  let lag = true;
  gh.listIssues = (repo, label, state) => {
    if (repo !== app.repo || (lag && state === 'all')) return Promise.resolve([]);
    return listIssues(repo, label, state);
  };
  const admission = svc.providerUsage.admit('codex', cfg.settings);
  assert.equal(admission.ok, true);
  const issue = await svc.file({ appId: 'b', comment: 'Preserve this queued issue' });
  assert.equal(svc.issues.a, undefined);
  assert.equal(svc.issues.b.items[0].state, 'approved');
  const fixer = new Fixer({ getConfig: () => cfg, gh, dataDir, tickets: svc, providerUsage: svc.providerUsage });
  assert.equal(await fixer.nextTicket(), null);
  assert.match(fixer.memory['josh/factory#1'].blockedReason, /Codex is already handling/);
  await svc.refresh('b');
  assert.deepEqual(svc.issues.b.items.map((item) => item.number), [issue.number]);
  admission.release();
  lag = false;
  assert.equal((await fixer.nextTicket()).issue.number, issue.number);
  await gh.setIssueLabels(app.repo, issue.number, ['factory', 'factory:working']);
  await svc.refresh('b');
  assert.equal(svc.issues.b.items[0].number, issue.number);
  assert.equal(svc.issues.b.items[0].state, 'working');
});

test('cancelling during write-up stops intake before it can approve the ticket', async () => {
  const { Fixer } = require('../src/main/fixer');
  const { svc, gh, cfg, dataDir } = setup({ autoApprove: true });
  let started;
  const drafting = new Promise((resolve) => { started = resolve; });
  svc.runEngine = ({ signal }) => new Promise((resolve) => {
    signal.addEventListener('abort', () => resolve({ ok: true, text: '{"title":"Too late"}' }), { once: true });
    started();
  });
  const fixer = new Fixer({ getConfig: () => cfg, gh, dataDir, tickets: svc });
  const filing = svc.file({ appId: 'a', comment: 'Keep this as history' });
  await drafting;
  assert.equal(svc.issues.a.items[0].state, 'drafting');
  await fixer.cancel(cfg.apps[0], 1);
  assert.equal(await filing, null);
  assert.equal(svc.issues.a.items[0].closed, true);
  assert.equal(gh.calls.some(([call, fields]) => call === 'update' && fields.labels), false);
});

test('Codex intake names the size model and records model and effort', async () => {
  const { svc, runs, cfg } = setup();
  Object.assign(cfg.settings, { defaultEngine: 'codex', codexFastModel: 'gpt-6-luna', codexEffort: 'medium' });
  svc.installedFn = async () => ({ codex: true });
  await svc.file({ appId: 'a', comment: 'make it blue' });
  assert.deepEqual([runs[0].model, runs[0].modelRole, runs[0].effort], ['gpt-6-luna', 'small', 'medium']);
  const [row] = svc.ledger.data.runs;
  assert.deepEqual([row.stage, row.engine, row.model, row.effort], ['intake', 'codex', 'gpt-6-luna', 'medium']);
});
