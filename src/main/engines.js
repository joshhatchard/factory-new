// Engine adapters: how to run each coding agent CLI on the Mac.
//
// Every engine runs with the user's own login and plan; the factory only
// starts the CLI. Prompts go in through a file on stdin.
//
// Modes:
//   draft - read-only: write a ticket from a comment. Must not edit files.
//   fix   - edit files in the factory's working clone to solve a ticket.
//
// Custom engines are a shell command. The factory sets:
//   FACTORY_MODE         draft | fix
//   FACTORY_PROMPT_FILE  path to the prompt (also piped on stdin)
//   FACTORY_SCREENSHOT   path to the screenshot, or empty
//   FACTORY_OUTPUT_FILE  (draft) write the reply here, or print it to stdout
//   FACTORY_ISSUE        issue number (fix), FACTORY_REPO owner/name
const { shellQuote: q } = require('./shell');
const EFFORTS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'];

const CLAUDE_FIX_TOOLS = [
  'Read', 'Edit', 'Write', 'Glob', 'Grep',
  'Bash(npm:*)', 'Bash(npx:*)', 'Bash(node:*)', 'Bash(git status:*)', 'Bash(git diff:*)', 'Bash(git log:*)',
].join(',');

const BUILT_IN = {
  claude: {
    name: 'Claude Code',
    bin: 'claude',
    draft: ({ promptFile, addDirs, model, sessionId }) =>
      `claude -p --output-format stream-json --verbose${workerSession(sessionId) ? ` --resume ${q(sessionId)}` : ''}${model ? ` --model ${q(model)}` : ''} --allowedTools Read,Glob,Grep ${addDirs.map((d) => `--add-dir ${q(d)}`).join(' ')} < ${q(promptFile)}`,
    fix: ({ promptFile, addDirs, model, sessionId }) =>
      `claude -p --output-format stream-json --verbose${workerSession(sessionId) ? ` --resume ${q(sessionId)}` : ''}${model ? ` --model ${q(model)}` : ''} --permission-mode acceptEdits --allowedTools ${q(CLAUDE_FIX_TOOLS)} ${addDirs
        .map((d) => `--add-dir ${q(d)}`)
        .join(' ')} < ${q(promptFile)}`,
  },
  codex: {
    name: 'Codex',
    bin: 'codex',
    draft: ({ promptFile, screenshot, outputFile, sessionId, effort, model }) =>
      `codex exec${workerSession(sessionId) ? ` resume ${q(sessionId)}` : ''} --json --skip-git-repo-check --sandbox read-only${codexEffort(effort)}${codexModel(model)} --output-last-message ${q(outputFile)}${
        screenshot ? ` --image=${q(screenshot)}` : ''
      } - < ${q(promptFile)}`,
    fix: ({ promptFile, screenshot, sessionId, effort, model }) =>
      `codex exec --sandbox workspace-write${workerSession(sessionId) ? ` resume ${q(sessionId)}` : ''} --json${codexEffort(effort)}${codexModel(model)}${screenshot ? ` --image=${q(screenshot)}` : ''} - < ${q(promptFile)}`,
    readsOutputFile: true,
  },
  gemini: {
    name: 'Gemini CLI',
    bin: 'gemini',
    draft: ({ promptFile }) => `gemini < ${q(promptFile)}`,
    fix: ({ promptFile }) => `gemini --yolo < ${q(promptFile)}`,
    screenshotInPrompt: (p) => `@${p}`,
  },
  aider: {
    name: 'Aider',
    bin: 'aider',
    draft: null, // aider is an editor, not a writer; drafting falls back to another engine
    fix: ({ promptFile, screenshot }) =>
      `aider --yes-always --no-auto-commits --no-gitignore${screenshot ? ` --read ${q(screenshot)}` : ''} --message-file ${q(promptFile)}`,
  },
};

// Factory creates and owns only worker sessions. Never resume an intake or
// reviewer conversation merely because its id happens to be in persisted data.
function workerSession(id) { return typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(id); }
function codexEffort(effort) { return EFFORTS.includes(effort) ? ` -c ${q(`model_reasoning_effort=${effort}`)}` : ''; }
function codexModel(model) {
  const name = model?.trim();
  return name ? ` --model=${q(name)}` : '';
}

function list(customEngines = []) {
  const engines = Object.entries(BUILT_IN).map(([id, e]) => ({ id, name: e.name, bin: e.bin, builtIn: true, canDraft: !!e.draft }));
  for (const c of customEngines) {
    if (!c || !c.id || !c.command || BUILT_IN[c.id]) continue;
    engines.push({ id: c.id, name: c.name || c.id, command: c.command, builtIn: false, canDraft: c.canDraft !== false });
  }
  return engines;
}

function find(id, customEngines = []) {
  return list(customEngines).find((e) => e.id === id) || null;
}

// Build the shell command for an engine run.
// opts: {promptFile, screenshot, outputFile, addDirs, issue, repo}
function invocation(engineId, mode, opts, customEngines = []) {
  const o = { addDirs: [], screenshot: null, ...opts };
  const builtIn = BUILT_IN[engineId];
  if (builtIn) {
    const build = builtIn[mode];
    if (!build) return null;
    return { command: build(o), env: {}, outputFile: builtIn.readsOutputFile ? o.outputFile : null };
  }
  const custom = (customEngines || []).find((c) => c && c.id === engineId);
  if (!custom || !custom.command) return null;
  if (mode === 'draft' && custom.canDraft === false) return null;
  return {
    command: `${custom.command} < ${q(o.promptFile)}`,
    env: {
      FACTORY_MODE: mode,
      FACTORY_PROMPT_FILE: o.promptFile,
      FACTORY_SCREENSHOT: o.screenshot || '',
      FACTORY_OUTPUT_FILE: o.outputFile || '',
      FACTORY_ISSUE: o.issue ? String(o.issue) : '',
      FACTORY_REPO: o.repo || '',
    },
    outputFile: o.outputFile || null,
  };
}

// How an engine wants a screenshot mentioned inside the prompt text.
function screenshotRef(engineId, path) {
  const e = BUILT_IN[engineId];
  return e && e.screenshotInPrompt ? e.screenshotInPrompt(path) : path;
}

module.exports = { BUILT_IN, list, find, invocation, screenshotRef, CLAUDE_FIX_TOOLS, workerSession };
