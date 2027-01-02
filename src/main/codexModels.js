// Which Codex models this account can use, read from the CLI's own cache. Every
// Codex run is resolved through here so a retired model is never passed on.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const EFFORTS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'];
const ROLE_SETTINGS = { small: 'codexFastModel', normal: 'codexNormalModel', planner: 'codexPlannerModel' };
const ROLE_BY_SETTING = Object.fromEntries(Object.entries(ROLE_SETTINGS).map(([role, key]) => [key, role]));
// A model that failed is tried again once the list changes, or after this long.
const FORGET_MS = 6 * 60 * 60 * 1000;

// Only errors the CLI itself reports belong here, never an agent's reply.
const MODEL_ERROR = /\bmodel_not_(?:found|supported|available)\b|\b(?:unsupported|unknown|invalid) model\b|\bmodel\b[\s:]*[`'"]?[\w.:-]*[`'"]?\s+(?:is\s+)?(?:not supported|unsupported|not available|no longer available|does not exist|not found|has been (?:deprecated|removed|retired))|[`'"][\w.:-]+[`'"]\s+model\s+(?:is\s+)?(?:not supported|not available|no longer available|does not exist)|do(?:es)? not have access to (?:the |this )?(?:requested )?model/i;
const isModelError = (text) => MODEL_ERROR.test(String(text || ''));

// "gpt-6.3-astra" -> 6.3
function generation(slug) {
  const match = String(slug || '').match(/(\d+)(?:\.(\d+))?/);
  return match ? Number(match[1]) * 1000 + Number(match[2] || 0) : null;
}

function clampEffort(requested, supported) {
  const wanted = EFFORTS.includes(requested) ? requested : 'medium';
  const levels = (supported || []).filter((level) => EFFORTS.includes(level))
    .sort((a, b) => EFFORTS.indexOf(a) - EFFORTS.indexOf(b));
  if (!levels.length || levels.includes(wanted)) return wanted;
  return levels.findLast((level) => EFFORTS.indexOf(level) < EFFORTS.indexOf(wanted)) || levels[0];
}

const notice = (from, to) => `Model ${from} is no longer available, using ${to}`;

class CodexModels {
  constructor({ home = null, now = Date.now } = {}) {
    this.home = home;
    this.now = now;
    this.cache = new Map(); // file -> {stamp, value}
    this.rejected = new Map(); // slug -> {signature, at}
    this.halt = null; // {signature, at}
  }

  file(name) {
    return path.join(this.home || process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), name);
  }

  read(name, parse) {
    const file = this.file(name);
    try {
      const stat = fs.statSync(file);
      const stamp = `${stat.mtimeMs}:${stat.size}`;
      let entry = this.cache.get(file);
      if (entry?.stamp !== stamp) {
        let value = null;
        try { value = parse(fs.readFileSync(file, 'utf8')); } catch {}
        entry = { stamp, value };
        this.cache.set(file, entry);
      }
      return entry.value;
    } catch { return null; }
  }

  // Listed models, best first. Null means the list is unknown.
  list() {
    return this.read('models_cache.json', (text) => {
      const models = JSON.parse(text).models
        .filter((m) => m && typeof m.slug === 'string' && m.slug && m.visibility === 'list' && m.supported_in_api !== false)
        .map((m) => ({
          slug: m.slug,
          priority: Number.isFinite(m.priority) ? m.priority : Number.MAX_SAFE_INTEGER,
          efforts: (Array.isArray(m.supported_reasoning_levels) ? m.supported_reasoning_levels : []).map((l) => l?.effort).filter(Boolean),
        }))
        .sort((a, b) => a.priority - b.priority);
      return models.length ? models : null;
    });
  }

  // The top-level `model` the CLI would use if none were passed.
  cliDefault() {
    return this.read('config.toml', (text) => {
      const top = text.split(/^\s*\[/m)[0];
      return top.match(/^\s*model\s*=\s*["']([^"'\n]+)["']/m)?.[1] || null;
    });
  }

  signature() { return (this.list() || []).map((m) => m.slug).sort().join(); }

  current(entry) { return !!entry && entry.signature === this.signature() && this.now() - entry.at < FORGET_MS; }

  isRejected(slug) { return this.current(this.rejected.get(slug)); }

  reject(slug) { if (slug) this.rejected.set(slug, { signature: this.signature(), at: this.now() }); }

  // No listed model works: stop spawning Codex until something changes.
  stop() { this.halt = { signature: this.signature(), at: this.now() }; }

  halted() { return this.current(this.halt); }

  reset() { this.halt = null; this.rejected.clear(); }

  // A run worked, so any outage is over.
  succeeded() { this.halt = null; this.recovered = true; }

  refresh() { this.cache.clear(); }

  usable() { return this.list()?.filter((m) => !this.isRejected(m.slug)) ?? null; }

  auto(role, models = this.usable()) {
    if (!models?.length) return null;
    return (role === 'small' && models.find((m) => m.slug.includes('luna'))) || models[0];
  }

  resolve({ model, role = 'normal', effort } = {}) {
    const configured = String(model || '').trim() || null;
    const list = this.list();
    // Unknown list: pass the configured model through. Naming the CLI default
    // keeps --model explicit and the ledger accurate.
    if (!list) {
      const passed = configured || this.cliDefault();
      return { model: passed, effort: clampEffort(effort), fallback: null, unavailable: this.halted() };
    }
    const models = this.usable();
    const pick = models.find((m) => m.slug === configured) || this.auto(role, models);
    if (!pick || this.halted()) return { model: null, effort: null, fallback: null, unavailable: true };
    const wanted = configured || this.cliDefault();
    const gone = wanted && !models.some((m) => m.slug === wanted);
    return {
      model: pick.slug, effort: clampEffort(effort, pick.efforts), unavailable: false,
      fallback: gone ? { from: wanted, to: pick.slug } : null,
    };
  }

  // What Settings and Factory Health show.
  describe(settings = {}) {
    const list = this.list();
    const best = this.auto('normal')?.slug || null;
    const notices = new Map();
    const newer = [];
    const add = (from, role) => {
      const to = this.auto(role)?.slug;
      if (from && to && !this.usable().some((m) => m.slug === from)) notices.set(`${from}>${to}`, { from, to, message: notice(from, to) });
    };
    if (list) {
      for (const [role, key] of Object.entries(ROLE_SETTINGS)) {
        const pin = String(settings[key] || '').trim();
        if (!pin) continue;
        add(pin, role);
        const to = this.auto(role)?.slug;
        // A pin chosen in Settings stays quiet until something newer appears.
        if (to && list.some((m) => m.slug === pin) && generation(pin) < generation(to) && settings.codexPinSeen?.[key] !== to) {
          newer.push({ key, from: pin, to });
        }
      }
      add(this.cliDefault(), 'normal');
      for (const slug of this.rejected.keys()) if (this.isRejected(slug)) add(slug, 'normal');
    }
    return { known: !!list, models: (list || []).map((m) => m.slug), best, notices: [...notices.values()], newer, unavailable: this.halted() };
  }

  // Records a choice made in Settings, so it counts as deliberate.
  noteChoice(settings, key) {
    const role = ROLE_BY_SETTING[key];
    if (!role) return;
    this.reset();
    settings.codexPinSeen = { ...settings.codexPinSeen, [key]: this.auto(role)?.slug || null };
  }
}

const shared = new CodexModels();

module.exports = { CodexModels, shared, clampEffort, generation, isModelError, notice, ROLE_SETTINGS };
