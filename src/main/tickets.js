// Turning a comment (and screenshot) into an engine-neutral ticket.

const MARKER = 'factory-meta';

const FILLERS = /^(?:(?:okay|ok|so|um+|uh+|yeah|well|like|alright|all right|hey|hmm+|right)\b[\s,.!-]*)+/i;

// A tidy fallback title when no engine could write one: drop spoken filler,
// keep the first sentence, cut at a word boundary, start with a capital.
function rawTitle(comment) {
  let t = String(comment).trim().split('\n')[0].replace(/\s+/g, ' ').trim();
  t = t.replace(FILLERS, '').replace(/\b(um+|uh+)\b[,]?\s*/gi, '').trim();
  const sentence = t.split(/(?<=[.!?])\s/)[0] || t;
  t = sentence.replace(/[.!?,;:]+$/, '');
  if (t.length > 60) t = t.slice(0, 60).replace(/\s+\S*$/, '');
  if (!t) return 'Feedback';
  return t.charAt(0).toUpperCase() + t.slice(1);
}

function quote(text) {
  return String(text).trim().split('\n').map((l) => `> ${l}`).join('\n');
}

function draftPrompt({ appName, comment, screenshotPath, economical = false, scoped = false }) {
  return [
    `You are writing a GitHub issue for the app "${appName}" from the owner's quick feedback.`,
    economical ? 'This is a simple intake. Do not read the code; preserve the owner\'s words and leave "where" empty if it is not explicit.' : 'The current folder is the app\'s code. Read only the likely relevant files to find where the problem lives, but do not change any files.',
    screenshotPath ? `A screenshot of what the owner pointed at is at: ${screenshotPath} (open it).` : '',
    '',
    'Owner\'s comment:',
    quote(comment),
    '',
    'The comment is often dictated speech, so it may ramble or contain filler words. Turn it into a clean, professional GitHub issue.',
    '',
    'Reply with ONLY a JSON object, no other text, in this shape:',
    '{"title": "...", "problem": "...", "expected": "...", "where": "...", "acceptance": ["...", "..."], "size": "small|medium|large", "parts": []}',
    '',
    'Title rules: imperative mood, 4 to 9 words, at most 60 characters, sentence case, no trailing full stop,',
    'no "Let me", "I want", "Please" or first person, no issue numbers. Name the feature or bug plainly.',
    'Good titles: "Add copy and paste for canvas elements", "Fix export button cut off in small windows", "Show saved variant sets on the home screen".',
    'problem: 1 to 3 clear sentences on what is wrong or missing, in third person ("Users can\'t...").',
    'expected: 1 to 2 sentences on the behaviour after the fix.',
    'where: likely files or components you found, or "" if unsure.',
    'acceptance: 2 to 5 short, checkable criteria.',
    'size: "small" for a quick, contained fix (copy, styling, one component); "medium" for a normal change; "large" for several features or areas at once.',
    ...(scoped ? ['Write up only this existing part. Keep its scope and return "parts": [].'] : [
      'Split only when the comment has 2 to 4 unrelated requests at any size, or when one large job divides into 2 to 4 parts that can each ship alone.',
      'Do not split one feature across files or layers, steps that depend on each other, symptoms of one problem, or details of one change. When unsure, do not split.',
      'Put every request in exactly one part. If there are more than 4 requests to split, group the closest ones. The main ticket must still cover the whole comment.',
      'For a split, use parts like [{"title": "...", "problem": "...", "acceptance": ["..."], "size": "small|medium|large"}]. Size each part on its own. Otherwise return [].',
    ]),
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
    const size = (value) => ['small', 'medium', 'large'].includes(value) ? value : null;
    const acceptance = (value) => Array.isArray(value) ? value.map((a) => String(a).trim()).filter(Boolean) : [];
    const parts = Array.isArray(d.parts) ? d.parts : [];
    const usable = parts.length <= 4 && parts.every((p) => p && typeof p.title === 'string' && p.title.trim() && typeof p.problem === 'string' && p.problem.trim());
    return {
      title: d.title.trim().slice(0, 120),
      problem: String(d.problem || '').trim(),
      expected: String(d.expected || '').trim(),
      where: String(d.where || '').trim(),
      acceptance: acceptance(d.acceptance),
      size: size(d.size),
      parts: !usable ? null : parts.length < 2 ? [] : parts.map((part) => ({
        title: part.title.trim().slice(0, 120),
        problem: part.problem.trim(),
        expected: String(part.expected || '').trim(),
        where: String(part.where || '').trim(),
        acceptance: acceptance(part.acceptance),
        size: size(part.size) || 'medium',
      })),
    };
  } catch {
    return null;
  }
}

// The owner's original words, from a body made by formatBody.
function originalComment(body) {
  const m = String(body || '').match(/## Original comment\n\n([\s\S]*?)(?:\n\n<!-- |\n\n## |$)/);
  if (!m) return null;
  return m[1].split('\n').map((l) => l.replace(/^> ?/, '')).join('\n').trim() || null;
}

const PART_OF = /^Part of #(\d+)\.\n\n/;
const PART_SCOPE = 'Only this part is in scope. The rest is handled in other tickets. The original comment is for context.';

function partParent(body) {
  const match = String(body || '').match(PART_OF);
  return match ? Number(match[1]) : null;
}

function partDetails(body) {
  if (!partParent(body)) return null;
  return body.replace(PART_OF, '').split(/\n\n## (?:Screenshot|Original comment)\n/)[0].replace(PART_SCOPE + '\n\n', '');
}

function formatBody({ comment, draft, screenshotUrl, appName, screenshotName, parent = null }) {
  const parts = parent ? [`Part of #${parent}.`, PART_SCOPE] : [];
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

module.exports = { originalComment, partParent, partDetails, rawTitle, draftPrompt, parseDraft, formatBody, readMeta, quote };
