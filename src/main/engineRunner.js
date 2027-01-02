// Runs an engine invocation and returns its reply text.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { run } = require('./shell');
const engines = require('./engines');
const { quotaWindow } = require('./providerUsage');
const { parseUsage } = require('./efficiency');
const codexModels = require('./codexModels');

function tempFile(dir, name, content) {
  fs.mkdirSync(dir, { recursive: true });
  const p = path.join(dir, name);
  if (content != null) fs.writeFileSync(p, content);
  return p;
}

// opts: {engineId, mode, prompt, cwd, screenshot, addDirs, customEngines, issue, repo,
//        onLine, onActivity, timeoutMs, workDir, runner, model, effort, modelRole}
// Replies carry the model and effort actually passed to the CLI.
async function runEngine(opts) {
  if (opts.engineId !== 'codex') {
    const res = await runOnce(opts);
    const claude = opts.engineId === 'claude';
    return { ...res, model: claude ? res.usage?.model || opts.model || null : null, effort: claude ? 'default' : null };
  }
  const catalog = opts.codexModels || codexModels.shared;
  const request = { model: opts.model, role: opts.modelRole, effort: opts.effort };
  const attempt = async (pick) => ({
    ...await runOnce({ ...opts, model: pick.model, effort: pick.effort }),
    model: pick.model, effort: pick.effort, fallback: pick.fallback,
  });
  const noModel = { ok: false, code: -1, text: '', stderr: '', error: 'No listed Codex model is available', model: null, effort: null, durationMs: 0, modelUnavailable: true };
  let pick = catalog.resolve(request);
  if (pick.unavailable) return noModel;
  let res = await attempt(pick);
  if (res.ok) catalog.succeeded();
  if (!res.modelError) return res;
  // The list was out of date: drop this model and try the next best, once.
  catalog.reject(pick.model);
  catalog.refresh();
  const next = catalog.resolve(request);
  if (next.unavailable || !next.model || next.model === pick.model) {
    catalog.stop();
    return { ...res, modelUnavailable: true };
  }
  const rejected = [res];
  res = await attempt(next);
  if (res.modelError) {
    catalog.reject(next.model);
    catalog.stop();
    return { ...res, rejected, modelUnavailable: true };
  }
  if (res.ok) catalog.succeeded();
  return { ...res, rejected, fallback: { from: pick.model, to: next.model } };
}

async function runOnce(opts) {
  const startedAt = Date.now();
  const observed = [];
  const parent = opts.workDir || os.tmpdir();
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  // A private run directory prevents same-millisecond collisions and keeps
  // both prompts and replies out of the durable Factory data directory.
  const workDir = fs.mkdtempSync(path.join(parent, 'factory-engine-'));
  const promptFile = tempFile(workDir, 'prompt.md', opts.prompt);
  const outputFile = tempFile(workDir, 'reply.txt', null);
  fs.chmodSync(promptFile, 0o600);
  const inv = engines.invocation(
    opts.engineId,
    opts.mode,
    { promptFile, outputFile, screenshot: opts.screenshot, addDirs: opts.addDirs || [], issue: opts.issue, repo: opts.repo, model: opts.model, effort: opts.effort, sessionId: opts.sessionId },
    opts.customEngines,
  );
  if (!inv) { fs.rmSync(workDir, { recursive: true, force: true }); return { ok: false, code: -1, text: '', error: `Engine "${opts.engineId}" can't ${opts.mode}` }; }
  opts.onLine?.('$ engine command started');
  try {
    const exec = opts.runner || run;
    const res = await exec(inv.command, {
      cwd: opts.cwd,
      signal: opts.signal,
      env: inv.env,
      // CLI JSONL commonly includes prompts and tool inputs. Keep it only in
      // process memory for parsing; never mirror it to the UI log.
      onLine: (line) => {
        observed.push(String(line));
        if (String(line).trim()) opts.onActivity?.();
      },
      timeoutMs: opts.timeoutMs || 30 * 60 * 1000,
    });
    const raw = `${res.stdout || observed.join('\n')}\n${res.stderr || ''}`;
    const decoded = parseEngineOutput(opts.engineId, raw);
    let text = decoded.text || (opts.engineId === 'claude' ? '' : res.stdout) || '';
    if (inv.outputFile && fs.existsSync(inv.outputFile)) {
      const fileText = fs.readFileSync(inv.outputFile, 'utf8');
      if (fileText.trim()) text = fileText;
    }
    // Include stdout/stderr because some CLI versions emit the final JSON there
    // rather than through the line callback. This is parsed, never persisted raw.
    const ok = res.code === 0 && !decoded.failed;
    // Never the reply text: an agent may legitimately discuss model errors.
    const modelError = !ok && codexModels.isModelError(`${decoded.errors.join('\n')}\n${res.stderr || ''}`);
    return { ok, code: res.code, text, stderr: res.stderr || decoded.errors.join('\n'), command: inv.command, usage: decoded.usage, quotaWindows: decoded.quotaWindows, durationMs: Date.now() - startedAt, modelError };
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

function parseEngineOutput(engineId, raw) {
  let usage = parseUsage(raw);
  const quotaWindows = new Map();
  let text = '';
  let claudeResult = false;
  let failed = false;
  const errors = [];
  let model = null;
  const modelOutput = new Map();
  for (const line of String(raw || '').split('\n')) {
    let event; try { event = JSON.parse(line); } catch { continue; }
    if (engineId === 'claude') {
      const info = event.type === 'rate_limit_event' ? event.rate_limit_info : null;
      if (info) {
        const type = ['five_hour', 'seven_day', 'seven_day_opus', 'seven_day_sonnet', 'seven_day_fable'].find((name) => name === info.rateLimitType);
        const window = quotaWindow(type || 'Reported limit', info.status === 'rejected' ? 100 : info.utilization * 100, info.resetsAt);
        if (window && (info.status === 'rejected' || Number.isFinite(info.utilization))) {
          quotaWindows.set(`${window.name}:${type ? '' : window.resetsAt}`, window);
        }
      }
      if (event.type === 'result' || typeof event.result === 'string') {
        claudeResult = true;
        failed = event.is_error === true;
        text = event.result || event.errors?.join('\n') || text;
        usage = parseUsage(line);
      } else if (!claudeResult) text ||= contentText(event.message?.content);
      // The main conversation's model, not a subagent's or a side call's.
      const named = event.type === 'system' ? event.model : event.parent_tool_use_id ? null : event.message?.model;
      if (named && named !== '<synthetic>') model = named;
      const models = event.modelUsage || {};
      for (const [name, value] of Object.entries(models)) {
        modelOutput.set(name, value.outputTokens ?? value.output_tokens ?? 0);
        usage.inputTokens ??= value.inputTokens ?? value.input_tokens ?? null;
        usage.outputTokens ??= value.outputTokens ?? value.output_tokens ?? null;
        usage.cacheReadTokens ??= value.cacheReadInputTokens ?? value.cache_read_input_tokens ?? null;
        usage.cacheWriteTokens ??= value.cacheCreationInputTokens ?? value.cache_creation_input_tokens ?? null;
      }
    }
    if (engineId === 'codex') {
      if (event.type === 'error' || event.type === 'turn.failed') {
        const message = event.message || event.error?.message;
        if (message) errors.push(String(message));
      }
      if (event.type === 'thread.started') usage.sessionId ||= event.thread_id || null;
      if (event.type === 'item.completed' && event.item?.type === 'agent_message') text ||= event.item?.text || contentText(event.item?.content) || '';
      if (event.type === 'turn.completed') {
        const u = event.usage || {};
        usage.inputTokens ??= u.input_tokens ?? null;
        usage.outputTokens ??= u.output_tokens ?? null;
        usage.cacheReadTokens ??= u.cached_input_tokens ?? null;
      }
    }
  }
  if (engineId === 'claude') usage.model = model || [...modelOutput].sort((a, b) => b[1] - a[1])[0]?.[0] || usage.model;
  return { text, usage, failed, errors, quotaWindows: [...quotaWindows.values()] };
}

function contentText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((part) => part?.text || '').filter(Boolean).join('\n');
  return '';
}

// Which engines are installed: checks `command -v` in the login shell.
async function installed(customEngines = [], exec = run) {
  const result = {};
  for (const e of engines.list(customEngines)) {
    const bin = e.bin || String(e.command).trim().split(/\s+/)[0];
    const r = await exec(`command -v ${bin.replace(/[^A-Za-z0-9_./-]/g, '')}`, { timeoutMs: 10000 });
    result[e.id] = r.code === 0;
  }
  return result;
}

module.exports = { runEngine, installed, parseEngineOutput };
