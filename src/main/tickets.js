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

function draftPrompt({ appName, comment, screenshotPath, economical = false }) {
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
    'parts: only when size is "large" and the work splits cleanly into 2 to 4 independent tickets, each shippable alone:',
    '[{"title": "...", "problem": "...", "acceptance": ["..."]}]. Otherwise [].',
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
      size: ['small', 'medium', 'large'].includes(d.size) ? d.size : null,
      parts: Array.isArray(d.parts)
        ? d.parts
            .filter((p) => p && typeof p.title === 'string' && p.title.trim())
            .slice(0, 4)
            .map((p) => ({
              title: p.title.trim().slice(0, 120),
              problem: String(p.problem || '').trim(),
              expected: '',
              where: '',
              acceptance: Array.isArray(p.acceptance) ? p.acceptance.map((a) => String(a).trim()).filter(Boolean) : [],
            }))
        : [],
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

module.exports = { originalComment, rawTitle, draftPrompt, parseDraft, formatBody, readMeta, quote };
