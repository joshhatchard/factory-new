// Factory settings, saved as JSON in the app's data folder.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const DEFAULT_SETTINGS = {
  autoApprove: false,
  autoMerge: false,
  pollSeconds: 60,
  shortcut: 'CommandOrControl+Shift+.',
  defaultEngine: 'claude',
  fixerPaused: false,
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
  const poll = Number(cfg.settings.pollSeconds);
  cfg.settings.pollSeconds = Number.isFinite(poll) ? Math.max(15, poll) : DEFAULT_SETTINGS.pollSeconds;
  if (!Array.isArray(cfg.settings.customEngines)) cfg.settings.customEngines = [];
  return cfg;
}

function normalizeApp(a) {
  return {
    id: a.id || crypto.randomUUID(),
    name: a.name || path.basename(a.path),
    path: a.path,
    repo: a.repo || null,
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

module.exports = { DEFAULT_SETTINGS, defaults, normalize, normalizeApp, load, save, guessRunCommand };
