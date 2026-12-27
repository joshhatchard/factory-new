const test = require('node:test');
const assert = require('node:assert');
const tickets = require('../src/main/tickets');

test('rawTitle uses the first line and shortens long ones', () => {
  assert.equal(tickets.rawTitle('Button is cut off\nmore detail'), 'Button is cut off');
  assert.ok(tickets.rawTitle('word '.repeat(30)).length <= 60);
  assert.equal(tickets.rawTitle('Okay, um, so the export button is cut off. Also other stuff'), 'The export button is cut off');
  assert.equal(tickets.rawTitle('   '), 'Feedback');
});

test('parseDraft finds JSON inside chatty output', () => {
  const d = tickets.parseDraft('Sure! Here it is:\n```json\n{"title":"Fix export button","problem":"Cut off","acceptance":["Visible at 800px"]}\n```');
  assert.equal(d.title, 'Fix export button');
  assert.deepEqual(d.acceptance, ['Visible at 800px']);
  assert.equal(tickets.parseDraft('no json here'), null);
  assert.equal(tickets.parseDraft('{"problem":"no title"}'), null);
  assert.equal(tickets.parseDraft('{broken'), null);
});

test('formatBody includes the spec, screenshot, original comment and metadata', () => {
  const body = tickets.formatBody({
    comment: 'export button is cut off',
    draft: { title: 't', problem: 'P', expected: 'E', where: 'src/Export.tsx', acceptance: ['A1', 'A2'] },
    screenshotUrl: 'https://github.com/o/r/blob/factory-screenshots/.factory/screens/s.png?raw=true',
    appName: 'Variant',
    screenshotName: 's.png',
  });
  assert.match(body, /## What to change\n\nP/);
  assert.match(body, /## Expected\n\nE/);
  assert.match(body, /- \[ \] A1\n- \[ \] A2/);
  assert.match(body, /!\[Screenshot\]\(https:\/\/github.com\/o\/r\/blob/);
  assert.match(body, /> export button is cut off/);
  assert.deepEqual(tickets.readMeta(body), { v: 1, app: 'Variant', screenshot: 's.png' });
});

test('formatBody without a draft uses the comment', () => {
  const body = tickets.formatBody({ comment: 'make it blue' });
  assert.match(body, /## What to change\n\nmake it blue/);
  assert.doesNotMatch(body, /Screenshot/);
});

test('draftPrompt mentions the screenshot and asks for JSON only', () => {
  const p = tickets.draftPrompt({ appName: 'Variant', comment: 'hi', screenshotPath: '/s.png' });
  assert.match(p, /\/s\.png/);
  assert.match(p, /ONLY a JSON object/);
});
