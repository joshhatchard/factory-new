// Account percentages come from provider metadata. The rolling budget uses
// Factory's own ledger and is independent of account capacity.
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { env, loginShell } = require('./shell');
const { capacityGate, providerCooldown } = require('./efficiency');

const PROVIDERS = ['claude', 'codex'];
const FRESH_MS = 2 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

function quotaWindow(name, usedPercent, resetsAt) {
  if (!Number.isFinite(usedPercent) || usedPercent < 0) return null;
  return { name, remaining: Math.max(0, 100 - usedPercent), resetsAt: Number.isFinite(resetsAt) && resetsAt > 0 ? resetsAt * 1000 : null };
}

function codexWindows(result) {
  const buckets = { [result?.rateLimits?.limitId || 'codex']: result?.rateLimits, ...result?.rateLimitsByLimitId };
  return Object.entries(buckets).flatMap(([id, bucket]) => ['primary', 'secondary'].map((key) => {
    const window = bucket?.[key];
    if (!window) return null;
    const duration = window.windowDurationMins;
    return quotaWindow(`${id} · ${duration ? `${duration} min` : key}`, window.usedPercent, window.resetsAt);
  }).filter(Boolean));
}

function readCodexQuota(cwd) {
  return new Promise((resolve) => {
    const child = spawn(loginShell(), ['-lc', 'exec codex app-server'], { cwd, env: env(), stdio: ['pipe', 'pipe', 'ignore'] });
    const lines = createInterface({ input: child.stdout });
    const finish = (windows = []) => {
      clearTimeout(timer);
      lines.close();
      child.kill();
      resolve(windows);
    };
    const timer = setTimeout(finish, 5000);
    const send = (request) => child.stdin.write(JSON.stringify(request) + '\n');
    child.on('error', () => finish());
    child.on('close', () => finish());
    child.stdin.on('error', () => finish());
    lines.on('line', (line) => {
      let message; try { message = JSON.parse(line); } catch { return; }
      if (message.id === 1) {
        if (!message.result) return finish();
        send({ method: 'initialized' });
        send({ method: 'account/rateLimits/read', id: 2 });
      }
      if (message.id === 2) finish(codexWindows(message.result));
    });
    send({ method: 'initialize', id: 1, params: { clientInfo: { name: 'factory', version: '0.1.0' }, capabilities: { experimentalApi: true } } });
  });
}

class ProviderUsage {
  constructor({ dataDir, ledger, readCodex = null, now = Date.now, codexModels = null }) {
    Object.assign(this, { dataDir, ledger, readCodex, now, codexModels });
    this.windows = new Map();
    this.active = new Set();
    this.checkedCodex = -Infinity;
    this.reading = null;
  }

  refresh(cwd = this.dataDir) {
    if (this.reading) return this.reading;
    if (this.active.has('codex') || !this.readCodex || this.now() - this.checkedCodex < 30_000) return;
    this.reading = Promise.resolve().then(() => this.readCodex(cwd)).catch(() => []).then((windows) => {
      this.checkedCodex = this.now();
      if (windows.length) this.observe('codex', windows);
      else this.windows.set('codex', (this.windows.get('codex') || []).map((window) => ({ ...window, unreadable: true })));
    }).finally(() => { this.reading = null; });
    return this.reading;
  }

  observe(engine, windows = []) {
    if (!windows.length) return;
    const now = this.now();
    const latest = engine === 'claude' ? this.windows.get(engine) || [] : [];
    const sameWindow = (left, right) => left.name === right.name && (left.name !== 'Reported limit' || left.resetsAt === right.resetsAt);
    this.windows.set(engine, [
      ...latest.filter((old) => (!old.resetsAt || old.resetsAt > now) && !windows.some((window) => sameWindow(old, window))),
      ...windows.map((window) => ({ ...window, at: now })),
    ]);
  }

  status(engine) {
    const now = this.now();
    return (this.windows.get(engine) || []).map((window) => ({
      ...window, fresh: !window.unreadable && now - window.at < FRESH_MS && (!window.resetsAt || window.resetsAt > now),
    }));
  }

  output(engine) {
    const since = this.now() - DAY_MS;
    return this.ledger.data.runs.reduce((total, run) => total + (
      run.engine === engine && run.stage !== 'outcome' && run.at > since && Number.isFinite(run.outputTokens) ? run.outputTokens : 0
    ), 0);
  }

  gate(engine, settings) {
    if (engine === 'codex' && this.codexModels?.halted()) {
      return { ok: false, reason: 'No listed Codex model works. Factory resumes when the model list or setting changes.' };
    }
    const reserve = settings.providerReservePercent?.[engine] ?? settings.usageReservePercent ?? 15;
    const manual = { ...settings, usageReservePercent: reserve };
    if (!PROVIDERS.includes(engine)) {
      const capacity = capacityGate(engine, manual);
      return capacity.ok ? providerCooldown(this.dataDir, engine, this.now()) : capacity;
    }
    const name = engine === 'claude' ? 'Claude Code' : 'Codex';
    const threshold = settings.conserveUsage ? Math.max(reserve, settings.conserveReservePercent ?? 30) : reserve;
    const windows = this.status(engine);
    const manualGate = capacityGate(engine, { ...manual, usageReservePercent: threshold });
    const limited = windows.filter((window) => window.fresh && window.remaining <= threshold);
    if (limited.length) {
      const resetsAt = limited.every((window) => window.resetsAt) ? Math.max(...limited.map((window) => window.resetsAt)) : null;
      return { ok: false, reason: `${name} capacity reached Factory's ${threshold}% reserve`, resetsAt };
    }
    const hasFresh = windows.some((window) => window.fresh);
    if (!hasFresh && !manualGate.ok) return manualGate;
    if (manualGate.unknown && windows.some((window) => !window.fresh && window.remaining <= threshold && window.resetsAt > this.now())) {
      return { ok: false, reason: `${name} last reported capacity within Factory's ${threshold}% reserve; waiting for an updated reading or reset` };
    }
    if (!hasFresh && manualGate.unknown && settings.conserveUsage) {
      return { ok: false, reason: `${name} quota is unavailable or stale; conserve mode is waiting for a capacity reading` };
    }
    const cooldown = providerCooldown(this.dataDir, engine, this.now());
    if (!cooldown.ok) return cooldown;
    const budget = settings.providerOutputBudget?.[engine] ?? 0;
    if (budget > 0 && this.output(engine) >= budget) {
      return { ok: false, reason: `${name} reached Factory's rolling 24-hour allowance of ${budget} output tokens` };
    }
    if (this.active.has(engine)) return { ok: false, reason: `${name} is already handling a Factory call` };
    return { ok: true };
  }

  // No await between the check and reservation. Release only after recording
  // the result, so the next caller sees both spend and any quota update.
  admit(engine, settings) {
    const gate = this.gate(engine, settings);
    if (!gate.ok) return gate;
    if (PROVIDERS.includes(engine)) this.active.add(engine);
    return { ok: true, release: () => {
      this.active.delete(engine);
      if (engine === 'codex') this.checkedCodex = -Infinity;
    } };
  }
}

module.exports = { ProviderUsage, PROVIDERS, quotaWindow, codexWindows, readCodexQuota };
