// Turning a comment (and screenshot) into an engine-neutral ticket.

const MARKER = 'factory-meta';

function rawTitle(comment) {
  const first = String(comment).trim().split('\n')[0].trim() || 'Feedback';
  return first.length > 72 ? `${first.slice(0, 69).trimEnd()}...` : first;
}

function quote(text) {
  return String(text).trim().split('\n').map((l) => `> ${l}`).join('\n');
}

function draftPrompt({ appName, comment, screenshotPath }) {
  return [
    `You are writing a GitHub issue for the app "${appName}" from the owner's quick feedback.`,
    'The current folder is the app\'s code. Read it to find where the problem lives, but do not change any files.',
    screenshotPath ? `A screenshot of what the owner pointed at is at: ${screenshotPath} (open it).` : '',
    '',
    'Owner\'s comment:',
    quote(comment),
    '',
    'Reply with ONLY a JSON object, no other text, in this shape:',
    '{"title": "short imperative title", "problem": "what is wrong or what to change, plainly", ' +
      '"expected": "what should happen instead", "where": "likely files or components, if you found them", ' +
      '"acceptance": ["checkable criterion", "..."]}',
    'Keep the owner\'s intent. Do not invent requirements they did not ask for.',
  ].filter((l) => l !== null).join('\n');
}

// Pull the first JSON object out of an engine's reply.
function parseDraft(text) {
  if (!text) return null;
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const d = JSON.parse(text.slice(start, end + 1));
    if (!d || typeof d.title !== 'string' || !d.title.trim()) return null;
    return {
      title: d.title.trim().slice(0, 120),
      problem: String(d.problem || '').trim(),
      expected: String(d.expected || '').trim(),
      where: String(d.where || '').trim(),
      acceptance: Array.isArray(d.acceptance) ? d.acceptance.map((a) => String(a).trim()).filter(Boolean) : [],
    };
  } catch {
    return null;
  }
}

function formatBody({ comment, draft, screenshotUrl, appName, screenshotName }) {
  const parts = [];
  if (draft) {
    if (draft.problem) parts.push(`## What to change\n\n${draft.problem}`);
    if (draft.expected) parts.push(`## Expected\n\n${draft.expected}`);
    if (draft.where) parts.push(`## Where to look\n\n${draft.where}`);
    if (draft.acceptance.length) parts.push(`## Acceptance criteria\n\n${draft.acceptance.map((a) => `- [ ] ${a}`).join('\n')}`);
  } else {
    parts.push(`## What to change\n\n${String(comment).trim()}`);
  }
  if (screenshotUrl) parts.push(`## Screenshot\n\n![Screenshot](${screenshotUrl})`);
  parts.push(`## Original comment\n\n${quote(comment)}`);
  const meta = { v: 1, app: appName || null, screenshot: screenshotName || null };
  parts.push(`<!-- ${MARKER} ${JSON.stringify(meta)} -->`);
  return parts.join('\n\n');
}

function readMeta(body) {
  const m = String(body || '').match(new RegExp(`<!-- ${MARKER} (\\{.*?\\}) -->`));
  if (!m) return null;
  try { return JSON.parse(m[1]); } catch { return null; }
}

module.exports = { rawTitle, draftPrompt, parseDraft, formatBody, readMeta, quote };
