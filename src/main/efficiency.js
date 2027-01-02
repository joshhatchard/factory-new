// Local, durable efficiency primitives. They deliberately store operational
// evidence only: never prompts, screenshots, environment variables, or tokens.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function readJson(file, fallback) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } }
function writeJson(file, value) { fs.mkdirSync(path.dirname(file), { recursive: true }); const tmp = `${file}.tmp`; fs.writeFileSync(tmp, JSON.stringify(value, null, 2)); fs.renameSync(tmp, file); }
function number(...values) { for (const value of values) if (Number.isFinite(Number(value))) return Number(value); return null; }

// Claude's print JSON and Codex's JSONL have changed shape over time. Read
// known fields defensively; null means unknown, never a made-up zero.
function parseUsage(text) {
  const found = { inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null, model: null, sessionId: null };
  for (const line of String(text || '').split('\n')) {
    let obj; try { obj = JSON.parse(line); } catch { continue; }
    const usage = obj.usage || obj.message?.usage || obj.result?.usage || obj.response?.usage || {};
    found.inputTokens ??= number(usage.input_tokens, usage.inputTokens, usage.prompt_tokens, usage.promptTokens);
    found.outputTokens ??= number(usage.output_tokens, usage.outputTokens, usage.completion_tokens, usage.completionTokens);
    found.cacheReadTokens ??= number(usage.cache_read_input_tokens, usage.cacheReadTokens, usage.cached_tokens, usage.cache_read_tokens);
    found.cacheWriteTokens ??= number(usage.cache_creation_input_tokens, usage.cacheWriteTokens, usage.cache_write_tokens);
    found.model ||= obj.model || obj.message?.model || obj.result?.model || null;
    found.sessionId ||= obj.session_id || obj.sessionId || obj.session?.id || obj.thread_id || null;
  }
  return found;
}

class UsageLedger {
  constructor(dataDir) { this.file = path.join(dataDir, 'usage-ledger.json'); this.data = readJson(this.file, { version: 1, runs: [] }); }
  record(entry) {
    const usage = entry.usage || {};
    const safe = {
      id: crypto.randomUUID(), at: Date.now(), repo: entry.repo, issue: Number(entry.issue), stage: entry.stage,
      attempt: Number(entry.attempt || 1), engine: entry.engine,
      // Codex is always given --model, so what was passed is what ran.
      model: (entry.engine === 'codex' ? entry.model || usage.model : usage.model || entry.model) || null,
      effort: entry.effort || null, ...(entry.ciRepair && { ciRepair: true }),
      sessionId: usage.sessionId || entry.sessionId || null, outcome: entry.outcome || 'unknown', reason: entry.reason || null,
      workerId: entry.workerId || null, repairOf: entry.repairOf || null,
      durationMs: Number.isFinite(entry.durationMs) ? entry.durationMs : null,
      inputTokens: usage.inputTokens ?? null, outputTokens: usage.outputTokens ?? null,
      cacheReadTokens: usage.cacheReadTokens ?? null, cacheWriteTokens: usage.cacheWriteTokens ?? null,
    };
    this.data.runs.push(safe); writeJson(this.file, this.data); return safe;
  }
  ticket(repo, issue) {
    const runs = this.data.runs.filter((r) => r.repo === repo && r.issue === Number(issue));
    // Keep every invocation as raw evidence, but do not charge a call that
    // demonstrably did no work. Unknown failures remain chargeable: absence
    // of a usage report must never be treated as a free call.
    const paidRuns = runs.filter((r) => r.stage !== 'outcome' && !unpaidFailure(r));
    const total = (key) => { const values = runs.map((r) => r[key]).filter(Number.isFinite); return values.length ? values.reduce((a, b) => a + b, 0) : null; };
    const stageAttempts = {};
    for (const run of paidRuns) stageAttempts[run.stage] = (stageAttempts[run.stage] || 0) + 1;
    // A retry is a deliberate repair turn. Failed initial work is evidence,
    // but does not become a second retry just because it failed; independent
    // planned workers and outcome observations never qualify.
    const retries = paidRuns.filter((r) => r.stage === 'retry' || r.repairOf).length;
    return { runs, paidRuns, paidAttempts: paidRuns.length, retries, stageAttempts, totals: { inputTokens: total('inputTokens'), outputTokens: total('outputTokens'), cacheReadTokens: total('cacheReadTokens'), cacheWriteTokens: total('cacheWriteTokens'), durationMs: total('durationMs') } };
  }
  repo(repo) { return this.data.runs.filter((r) => r.repo === repo); }
  recordOutcome({ repo, issue, taskClass, outcome, retries = 0, engine = null, changedFiles = [] }) {
    // Outcomes are free observations, not engine calls. Keep their retry
    // evidence separate so they can train routing without consuming budget.
    const safe = { id: crypto.randomUUID(), at: Date.now(), repo, issue: Number(issue), stage: 'outcome', engine, model: null, effort: null, sessionId: null, outcome: outcome || 'unknown', reason: taskClass || 'unknown', retries: Math.max(0, Number(retries) || 0), changedFiles: normalizePaths(changedFiles) };
    this.data.runs.push(safe); writeJson(this.file, this.data); return safe;
  }
  // Quality per model. A ticket counts for the model that first implemented it,
  // once it has merged or Factory gave up on it (`failed`: "repo#issue").
  modelSummary({ failed = new Set() } = {}) {
    const models = new Map();
    const tickets = new Map();
    const row = (run) => {
      const id = `${run.engine}:${run.model}`;
      if (!models.has(id)) models.set(id, { engine: run.engine, model: run.model, runs: 0, outputTokens: 0, tickets: 0, firstTry: 0, repairs: 0 });
      return models.get(id);
    };
    for (const run of this.data.runs) {
      const key = `${run.repo}#${run.issue}`;
      const ticket = tickets.get(key) || { writer: null, merged: false, repairs: 0, workers: new Set() };
      tickets.set(key, ticket);
      if (run.stage === 'outcome') { ticket.merged ||= run.outcome === 'merged'; continue; }
      if (unpaidFailure(run)) continue;
      if (run.model) {
        const model = row(run);
        model.runs++;
        model.outputTokens += Number.isFinite(run.outputTokens) ? run.outputTokens : 0;
      }
      const repair = run.stage === 'retry' || !!run.repairOf || !!run.ciRepair;
      if (run.stage === 'fix' && !repair) {
        ticket.writer ||= run.model ? run : null;
        // The same worker implementing again is a repair round.
        const worker = run.workerId || '';
        if (ticket.workers.has(worker)) ticket.repairs++;
        ticket.workers.add(worker);
      } else if (repair) ticket.repairs++;
    }
    for (const [key, ticket] of tickets) {
      if (!ticket.writer || !(ticket.merged || failed.has(key))) continue;
      const model = row(ticket.writer);
      model.tickets++;
      model.repairs += ticket.repairs;
      if (ticket.merged && !ticket.repairs) model.firstTry++;
    }
    return [...models.values()].map(({ firstTry, repairs, ...model }) => ({
      ...model,
      mergedFirstTry: model.tickets ? firstTry / model.tickets : null,
      averageRepairs: model.tickets ? repairs / model.tickets : null,
    })).sort((a, b) => b.runs - a.runs);
  }
  outcomes({ repo, engine, taskClass } = {}) {
    return this.data.runs.filter((r) => r.stage === 'outcome'
      && (!repo || r.repo === repo) && (!engine || r.engine === engine) && (!taskClass || r.reason === taskClass));
  }
}

// A failed call is not an attempt when it demonstrably did no work: it ended
// within seconds, reported zero tokens, or the provider refused it on a limit.
const UNSTARTED_MS = 5000;

function unpaidFailure(run) {
  if (run.outcome !== 'failed') return false;
  if (run.reason === 'model-unavailable') return true;
  const noPositiveCache = (!Number.isFinite(run.cacheReadTokens) || run.cacheReadTokens <= 0)
    && (!Number.isFinite(run.cacheWriteTokens) || run.cacheWriteTokens <= 0);
  const explicitZeroWork = Number.isFinite(run.inputTokens) && run.inputTokens === 0
    && Number.isFinite(run.outputTokens) && run.outputTokens === 0 && noPositiveCache;
  const quotaDenied = /rate.limit|too many requests|quota|five[ -]?hour|usage limit|limit.*reset|reset.*limit/i.test(String(run.reason || ''));
  return quotaDenied || explicitZeroWork || (Number.isFinite(run.durationMs) && run.durationMs < UNSTARTED_MS);
}

// This is deliberately based on persisted observations only. An absent usage
// signal is unknown, not a made-up zero that could accidentally authorize spend.
function spendGate(history, settings = {}) {
  const attempts = Number(settings.ticketAttemptLimit || 5);
  const budget = Number(settings.ticketOutputBudget || 0);
  if (Number.isFinite(attempts) && history.paidAttempts >= attempts) return { ok: false, reason: `Configured attempt limit (${attempts}) has been reached` };
  if (Number.isFinite(budget) && budget > 0 && Number.isFinite(history.totals.outputTokens) && history.totals.outputTokens >= budget) return { ok: false, reason: `Configured output budget (${budget} tokens) has been reached` };
  return { ok: true };
}

function capacityGate(engineId, settings = {}) {
  const reserve = Math.max(0, Math.min(100, Number(settings.usageReservePercent ?? 15)));
  const raw = settings.engineRemainingPercent?.[engineId];
  if (raw === '' || raw == null || !Number.isFinite(Number(raw))) return { ok: true, unknown: true };
  const remaining = Math.max(0, Math.min(100, Number(raw)));
  return remaining > reserve
    ? { ok: true, remaining }
    : { ok: false, remaining, reason: `${engineId} has ${remaining}% manual capacity remaining; Factory preserves the ${reserve}% reserve` };
}

function providerCooldownFile(dataDir) { return path.join(dataDir, 'provider-cooldowns.json'); }
function providerCooldown(dataDir, engineId, now = Date.now()) {
  const until = Number(readJson(providerCooldownFile(dataDir), {})[engineId] || 0);
  return until > now ? { ok: false, until, reason: `${engineId} hit its usage limit; Factory retries after ${new Date(until).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}` } : { ok: true };
}
// When a CLI says when its limit resets, wait until then instead of asking
// every few minutes. Times are in this Mac's timezone, as both CLIs print them.
//   "try again at Dec 28th, 2026 12:33 AM"  "try again at 7:30 PM"  "resets 10:20pm"
function quotaResetAt(text, now = Date.now()) {
  const fallback = now + 5 * 60 * 1000;
  const m = String(text || '').match(/(?:try again at|resets?(?:\s+at)?)\s+(?:(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s*(?:(\d{4}),?\s*)?(?:at\s+)?)?(\d{1,2})(?::(\d{2}))?\s*([ap])m\b/i);
  if (!m) return fallback;
  const at = new Date(now);
  if (m[1]) at.setFullYear(m[3] ? Number(m[3]) : at.getFullYear(), ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(m[1].toLowerCase()), Number(m[2]));
  at.setHours((Number(m[4]) % 12) + (m[6].toLowerCase() === 'p' ? 12 : 0), Number(m[5] || 0), 0, 0);
  const day = 24 * 60 * 60 * 1000;
  // A bare time that just passed is a stale message; one long past is tomorrow.
  if (!m[1] && now - at.getTime() > 15 * 60 * 1000) at.setDate(at.getDate() + 1);
  if (m[1] && !m[3] && now - at.getTime() > day) at.setFullYear(at.getFullYear() + 1);
  const until = at.getTime() + 60 * 1000;
  return until > now && until - now <= 8 * day ? until : fallback;
}
function setProviderCooldown(dataDir, engineId, until) {
  const file = providerCooldownFile(dataDir); const state = readJson(file, {});
  state[engineId] = Number(until); writeJson(file, state);
}

function normalizePaths(paths) { return [...new Set((paths || []).map((p) => String(p).replace(/^\.\//, '')).filter(Boolean))]; }
function scopesOverlap(a, b) {
  a = normalizePaths(a); b = normalizePaths(b); if (!a.length || !b.length) return true;
  // The owned clone may be on a case-insensitive filesystem.
  const fold = (p) => p.normalize('NFD').toLowerCase();
  const other = b.map(fold);
  return a.map(fold).some((x) => other.some((y) => x === y || x.startsWith(`${y}/`) || y.startsWith(`${x}/`)));
}
function validScopePath(value) {
  return typeof value === 'string' && value.length <= 240 && /^[\w.@-]+(?:\/[\w.@-]+)*$/.test(value)
    && value.split('/').every((part) => !/^(?:\.{1,2}|\.git)$/i.test(part));
}
function pathsFromIssue(issue) {
  // A URL, markdown image, metadata field, or prose with a slash is not a
  // trustworthy ownership declaration. Unknown scope intentionally serializes
  // work rather than guessing that two tickets are independent.
  const text = `${issue.title || ''}\n${issue.body || ''}`;
  const paths = new Set();
  for (const [, value] of text.matchAll(/(?<!`)`([^`\n]+)`(?!`)/g)) {
    if (!value.includes('/') && !value.includes('.') && !/^[A-Z][A-Za-z0-9_-]*$/.test(value)) continue;
    const rel = value.replace(/^\.\//, '');
    if (!validScopePath(rel) || rel === 'unknown') return [];
    paths.add(rel);
    if (paths.size > 32) return [];
  }
  return [...paths];
}
class Scheduler {
  canRun(candidate, active) {
    return !this.blockedReason(candidate, active);
  }
  blockedReason(candidate, active = []) {
    const job = active.find((job) => job.repo === candidate.repo && job.number !== candidate.number && scopesOverlap(candidate.paths, job.paths));
    if (!job) return null;
    const reason = job.scopeError || (!candidate.paths?.length ? 'this ticket’s file scope is unknown'
      : !job.paths?.length ? 'its file scope is unknown' : 'file scopes are overlapping');
    return `Waiting for #${job.number} because ${reason}`;
  }
}

class ProjectBrain {
  constructor(dataDir) { this.dir = path.join(dataDir, 'brain'); }
  file(repo) { return path.join(this.dir, `${repo.replace('/', '__')}.json`); }
  context(repo, paths = []) { return contextFor(readJson(this.file(repo), { files: {}, lessons: [], conventions: [] }), paths); }
  seed(repo, files = []) {
    const state = readJson(this.file(repo), { revision: null, files: {}, lessons: [], conventions: [] });
    if (Object.keys(state.files).length) return contextFor(state);
    // The initial map deliberately uses tracked path names only; it never
    // slurps repository contents, credentials, or generated files.
    for (const rel of normalizePaths(files).slice(0, 2000)) state.files[rel] = { bytes: null, summary: 'tracked file' };
    state.updatedAt = Date.now(); writeJson(this.file(repo), state);
    return contextFor(state);
  }
  update({ repo, cwd, revision, changedFiles = [], conventions = [], preserveMissing = false }) {
    const old = readJson(this.file(repo), { revision: null, files: {}, lessons: [], conventions: [] });
    if (old.revision === revision && !changedFiles.length) return { changed: false, context: contextFor(old) };
    for (const rel of normalizePaths(changedFiles)) {
      const file = path.join(cwd, rel);
      try {
        const stat = fs.lstatSync(file);
        if (!safeMapPath(rel) || stat.isSymbolicLink() || !stat.isFile()) { delete old.files[rel]; continue; }
        const sample = fs.readFileSync(file);
        if (sample.includes(0)) { delete old.files[rel]; continue; }
        old.files[rel] = structuralFile(rel, stat.size, sample.toString('utf8').split('\n').length);
      } catch { if (preserveMissing) old.files[rel] ||= { bytes: null, summary: 'changed in verified merge (content unavailable)' }; else delete old.files[rel]; }
    }
    if (Array.isArray(conventions) && conventions.length) old.conventions = conventions.map(String).filter(Boolean).slice(0, 30);
    old.revision = revision; old.updatedAt = Date.now(); writeJson(this.file(repo), old);
    return { changed: true, context: contextFor(old) };
  }
  updateVerified({ repo, revision, files = [], conventions = [], lessons = [] }) {
    const state = readJson(this.file(repo), { revision: null, files: {}, lessons: [], conventions: [] });
    if (!revision) return { changed: false, deferred: true, context: contextFor(state) };
    const present = new Set();
    for (const item of files.slice(0, 2000)) {
      const rel = String(item.path || '');
      if (!safeMapPath(rel) || item.symlink || item.binary || item.type !== 'blob') continue;
      present.add(rel);
      state.files[rel] = structuralFile(rel, item.bytes, item.lines);
    }
    // This is a complete, verified tree inventory, so deletions are real.
    for (const rel of Object.keys(state.files)) if (!present.has(rel)) delete state.files[rel];
    state.revision = revision; state.updatedAt = Date.now();
    if (Array.isArray(conventions)) state.conventions = conventions.map(String).filter(usefulLesson).slice(-30);
    if (Array.isArray(lessons)) state.lessons = [...(state.lessons || []), ...lessons.map(String).filter(usefulLesson)].slice(-30);
    writeJson(this.file(repo), state); return { changed: true, context: contextFor(state) };
  }
  learn(repo, lesson, { verified = false } = {}) { if (!verified || !usefulLesson(lesson)) return false; const state = readJson(this.file(repo), { files: {}, lessons: [], conventions: [] }); state.lessons = [...(state.lessons || []), String(lesson).slice(0, 300)].slice(-30); writeJson(this.file(repo), state); return true; }
}
function safeMapPath(file) { return !!file && !/(^|\/)(?:\.env(?:\.|$)|credentials?|secrets?|id_rsa|.*\.pem|.*\.key)(?:$|\/)/i.test(file) && !/\.(?:png|jpe?g|gif|webp|pdf|zip|gz|woff2?|ico|mp[34]|mov|exe|dll)$/i.test(file); }
function structuralFile(file, bytes = null, lines = null) { const ext = path.extname(file).slice(1).toLowerCase() || 'extensionless'; return { bytes: Number.isFinite(bytes) ? bytes : null, summary: `${ext} source${Number.isFinite(lines) ? `, ${lines} lines` : ''}` }; }
function usefulLesson(value) { const text = String(value || '').trim(); return text.length >= 12 && text.length <= 300 && !/^#?\d+\s+merged:/i.test(text) && /(test|check|repair|retry|pattern|convention|validation|review)/i.test(text); }
function contextFor(state, paths = []) {
  const wanted = normalizePaths(paths);
  const entries = Object.entries(state.files || {}).filter(([file]) => !wanted.length || wanted.some((p) => file === p || file.startsWith(`${p}/`) || p.startsWith(`${file}/`))).sort(([a], [b]) => a.localeCompare(b)).slice(0, 80);
  return [...entries.map(([f, v]) => `- ${f}: ${v.summary}`), ...(state.conventions || []).map((l) => `- convention: ${l}`), ...(state.lessons || []).map((l) => `- lesson: ${l}`)].join('\n').slice(0, 12000);
}

function taskClass(issue = {}) { return issue.size || (/migration|architecture|security|multiple|refactor/i.test(`${issue.title || ''} ${issue.body || ''}`) ? 'complex' : 'medium'); }
function adaptiveEffort(history, { repo, engine, taskClass: kind }) {
  if (!history?.outcomes) return null;
  const outcomes = history.outcomes({ repo, engine, taskClass: kind });
  // Six observed completed tickets is intentionally a modest threshold: a
  // handful of lucky runs must not make Factory less careful.
  if (outcomes.length < 6) return null;
  const troubled = outcomes.filter((r) => r.outcome !== 'merged' || Number(r.retries || 0) > 0).length;
  return troubled === 0 ? 'low' : (troubled / outcomes.length >= 0.25 ? 'high' : null);
}

function routeTask({ repo = null, issue, engineId, settings = {}, attempts = 0, history = null }) {
  if (engineId && engineId !== 'auto') return { engineId, model: null, effort: 'explicit' };
  const size = issue.size || ''; const text = `${issue.title || ''} ${issue.body || ''}`;
  const complex = size === 'large' || /migration|architecture|security|multiple|refactor/i.test(text);
  if (complex) return { engineId: settings.defaultEngine || 'claude', model: settings.complexModel || settings.normalModel || null, effort: 'high' };
  const chosen = settings.defaultEngine || 'claude';
  const effort = adaptiveEffort(history, { repo, engine: chosen, taskClass: taskClass(issue) }) || (size === 'small' ? 'low' : 'normal');
  // High effort must carry a concrete escalation, not merely a UI label.
  return { engineId: chosen, model: effort === 'low' ? (settings.fastModel || null) : (effort === 'high' ? (settings.complexModel || settings.plannerModel || settings.normalModel || null) : (settings.normalModel || null)), effort };
}

function plannerPrompt({ issue, base, context = '' }) {
  return [
    `Read-only planning for Factory issue #${issue.number} against base ${base}. Do not edit files, run installs, commit, push, or create a branch.`,
    'Return ONLY JSON: {"tasks":[{"id":"short-id","title":"...","paths":["relative/file.js"],"acceptance":["checkable result"],"dependsOn":[]}]}.',
    'Make 1 task unless independent file ownership makes 2-4 tasks materially safer. Every task needs non-overlapping owned paths and at least one acceptance criterion. Dependencies must name earlier task ids. The planner is never an implementation worker.',
    `Title: ${issue.title || ''}`, issue.body || '', context ? `Relevant project context:\n${context}` : '',
  ].filter(Boolean).join('\n\n');
}
function validatePlan(value) {
  const raw = Array.isArray(value?.tasks) ? value.tasks.slice(0, 4) : [];
  if (!raw.length) return { ok: false, reason: 'planner returned no tasks' };
  const seen = new Set(); const tasks = [];
  for (const item of raw) {
    const id = String(item?.id || '').replace(/[^\w-]/g, '').slice(0, 40);
    const paths = normalizePaths(item?.paths);
    const acceptance = Array.isArray(item?.acceptance) ? item.acceptance.map(String).filter(Boolean).slice(0, 8) : [];
    const dependsOn = Array.isArray(item?.dependsOn) ? item.dependsOn.map(String) : [];
    if (!id || seen.has(id) || !paths.length || !acceptance.length || dependsOn.some((dep) => !seen.has(dep))) return { ok: false, reason: 'planner tasks must be ordered with owned paths and acceptance' };
    if (tasks.some((task) => scopesOverlap(task.paths, paths))) return { ok: false, reason: 'planner task paths overlap' };
    seen.add(id); tasks.push({ id, title: String(item.title || id).slice(0, 120), paths, acceptance, dependsOn });
  }
  return { ok: true, plan: { tasks } };
}

function reviewGate({ changedFiles = [], head, reviewedHead, verdict, approved = false, incomplete = false, highRisk = false, impactClassified = false }) {
  // Unknown and documentation-only changes can still contain executable or
  // sensitive additions. Every PR therefore needs an exact clean verdict.
  if (!Array.isArray(changedFiles) || !changedFiles.length || changedFiles.some((f) => !f || f === 'unknown')) return { required: true, ok: false, reason: 'changed paths are unknown; review is required' };
  if (incomplete) return { required: true, ok: false, reason: 'review diff was truncated or binary; manual review required' };
  if (reviewedHead !== head) return { required: true, ok: false, reason: 'diff has not been reviewed at this head' };
  if (verdict !== 'clean') return { required: true, ok: false, reason: 'review did not explicitly report a clean verdict' };
  if (!impactClassified && (highRisk || changedFiles.some((f) => /auth|security|payment|billing|permission|\.github\/workflows|(^|\/)(?:bin\/)?[^/]*\.(?:sh|bash|zsh|ps1|exe|bat|cmd)$/i.test(f))) && !approved) return { required: true, ok: false, reason: 'human approval required' };
  return { required: true, ok: true };
}

module.exports = { UsageLedger, parseUsage, scopesOverlap, validScopePath, pathsFromIssue, Scheduler, ProjectBrain, routeTask, taskClass, plannerPrompt, validatePlan, reviewGate, spendGate, capacityGate, providerCooldown, setProviderCooldown, quotaResetAt };
