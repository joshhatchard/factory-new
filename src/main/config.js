// Factory settings, saved as JSON in the app's data folder.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { product } = require('../product');

const DEFAULT_SETTINGS = {
  autoApprove: false,
  autoMerge: true,
  pollSeconds: 60,
  shortcut: 'Control+Alt+F',
  defaultEngine: 'claude',
  fixerPaused: false,
  openAtLogin: false,
  selfUpdate: false,
  showInDock: false,
  parallelTickets: 2,
  fullLocalChecks: false,
  fastModel: 'haiku',
  normalModel: 'sonnet',
  complexModel: '',
  plannerModel: 'opus',
  codexFastModel: '',
  codexNormalModel: '',
  codexPlannerModel: '',
  codexEffort: 'medium',
  codexPinSeen: {},
  ticketOutputBudget: 20000,
  ticketAttemptLimit: 5,
  usageReservePercent: 15,
  providerReservePercent: {},
  providerOutputBudget: { claude: 40000, codex: 40000 },
  conserveUsage: false,
  conserveReservePercent: 30,
  engineRemainingPercent: {},
  allowAlternateEngine: false,
  requireDiffReview: true,
  followUpDailyLimit: 3,
  customEngines: [],
};

function defaults() {
  return { apps: [], selectedAppId: null, settings: { ...DEFAULT_SETTINGS } };
}

function normalize(raw) {
  const cfg = defaults();
  if (!raw || typeof raw !== 'object') return cfg;
  cfg.apps = Array.isArray(raw.apps) ? raw.apps.filter((a) => a && a.path).map(normalizeApp) : [];
  cfg.selectedAppId = cfg.apps.some((a) => a.id === raw.selectedAppId) ? raw.selectedAppId : cfg.apps[0]?.id ?? null;
  cfg.settings = { ...DEFAULT_SETTINGS, ...(raw.settings || {}) };
  cfg.settings.selfUpdate = cfg.settings.selfUpdate === true;
  const poll = Number(cfg.settings.pollSeconds);
  cfg.settings.pollSeconds = Number.isFinite(poll) ? Math.max(15, poll) : DEFAULT_SETTINGS.pollSeconds;
  for (const key of ['codexFastModel', 'codexNormalModel', 'codexPlannerModel']) {
    // '' is "Auto (best available)".
    const model = typeof cfg.settings[key] === 'string' ? cfg.settings[key].trim() : '';
    cfg.settings[key] = model.toLowerCase() === 'auto' ? '' : model;
  }
  const seen = cfg.settings.codexPinSeen;
  cfg.settings.codexPinSeen = seen && typeof seen === 'object' && !Array.isArray(seen) ? seen : {};
  if (!['low', 'medium', 'high', 'xhigh'].includes(cfg.settings.codexEffort)) cfg.settings.codexEffort = DEFAULT_SETTINGS.codexEffort;
  if (!Number.isInteger(cfg.settings.followUpDailyLimit) || cfg.settings.followUpDailyLimit < 0) {
    cfg.settings.followUpDailyLimit = DEFAULT_SETTINGS.followUpDailyLimit;
  }
  if (!Array.isArray(cfg.settings.customEngines)) cfg.settings.customEngines = [];
  if (!cfg.settings.engineRemainingPercent || typeof cfg.settings.engineRemainingPercent !== 'object' || Array.isArray(cfg.settings.engineRemainingPercent)) cfg.settings.engineRemainingPercent = {};
  for (const [engine, remaining] of Object.entries(cfg.settings.engineRemainingPercent)) {
    if (remaining === '' || remaining == null) continue;
    const n = Number(remaining);
    cfg.settings.engineRemainingPercent[engine] = Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : '';
  }
  const bounded = (value, max, fallback) => Number.isInteger(value) && value >= 0 && value <= max ? value : fallback;
  const reserves = cfg.settings.providerReservePercent;
  const budgets = cfg.settings.providerOutputBudget;
  cfg.settings.providerReservePercent = {};
  cfg.settings.providerOutputBudget = {};
  for (const id of ['claude', 'codex']) {
    const reserve = bounded(reserves?.[id], 100);
    if (reserve != null) cfg.settings.providerReservePercent[id] = reserve;
    cfg.settings.providerOutputBudget[id] = bounded(budgets?.[id], Number.MAX_SAFE_INTEGER, DEFAULT_SETTINGS.providerOutputBudget[id]);
  }
  cfg.settings.conserveUsage = cfg.settings.conserveUsage === true;
  cfg.settings.conserveReservePercent = bounded(cfg.settings.conserveReservePercent, 100, DEFAULT_SETTINGS.conserveReservePercent);
  // The first default (Cmd+Shift+.) clashes with Finder and other apps.
  if (!cfg.settings.shortcut || cfg.settings.shortcut === 'CommandOrControl+Shift+.') cfg.settings.shortcut = DEFAULT_SETTINGS.shortcut;
  return cfg;
}

function isFactoryCheckout(dir) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    return product.isSelfRepo(pkg?.factoryProduct?.selfRepo);
  } catch { return false; }
}

function normalizeApp(a) {
  return {
    id: a.id || crypto.randomUUID(),
    name: a.name || path.basename(a.path),
    path: a.path,
    repo: a.repo || null,
    // Keep checkout identity when its ticket destination changes.
    isFactory: a.isFactory === true || product.isSelfRepo(a.repo) || isFactoryCheckout(a.path),
    runCommand: a.runCommand || 'npm run dev',
    branch: a.branch || 'main',
    autoPull: a.autoPull !== false,
    engine: a.engine || null, // null = use settings.defaultEngine
    checkCommand: a.checkCommand || '', // '' = detect from package.json
  };
}

function load(file) {
  try {
    return normalize(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch {
    return defaults();
  }
}

function save(file, cfg) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2));
  fs.renameSync(tmp, file);
}

// Guess a run command from package.json scripts.
function guessRunCommand(pkg) {
  const scripts = (pkg && pkg.scripts) || {};
  for (const s of ['local', 'dev', 'start']) if (scripts[s]) return s === 'start' ? 'npm start' : `npm run ${s}`;
  return 'npm run dev';
}

// Electron accelerator -> what to show people, e.g. "Control+Alt+F" -> "⌃⌥F".
function prettyShortcut(accel, mac = process.platform === 'darwin') {
  if (!accel) return '';
  const map = mac
    ? { CommandOrControl: '⌘', CmdOrCtrl: '⌘', Command: '⌘', Cmd: '⌘', Control: '⌃', Ctrl: '⌃', Alt: '⌥', Option: '⌥', Shift: '⇧', Super: '⌘' }
    : { CommandOrControl: 'Ctrl+', CmdOrCtrl: 'Ctrl+', Control: 'Ctrl+', Ctrl: 'Ctrl+', Alt: 'Alt+', Option: 'Alt+', Shift: 'Shift+', Super: 'Super+' };
  return accel.split('+').map((k) => map[k] ?? k).join('');
}

module.exports = { prettyShortcut, DEFAULT_SETTINGS, defaults, normalize, normalizeApp, load, save, guessRunCommand };
