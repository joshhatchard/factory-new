// A fake window.factory for reviewing the windows in a browser (vite dev only).
// One ticket for every state the interface has to explain.
import type { FactoryApi } from './factory';
import type { AppInfo, Engine, FactoryState, LogEntry, Memory, Settings, Ticket, TicketState, Usage } from './types';

const REPO = 'demo/notes';
const now = Date.now();
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();

const ticket = (number: number, title: string, state: TicketState, patch: Partial<Ticket> = {}): Ticket => ({
  number, title, state, engine: null, closed: false, updatedAt: ago(number),
  url: `https://github.com/${REPO}/issues/${number}`,
  labels: ['factory', 'size:small'],
  body: `## What to change\n\n${title}. The owner noticed this while using the app.\n\n## Acceptance criteria\n\n- [ ] Works in a small window\n- [ ] Existing \`npm test\` passes`,
  ...patch,
});

const concerns = 'Two problems:\n\n- **Empty export** still writes a file in `src/export.js`.\n- The new test never fails:\n\n```js\nassert.ok(true);\n```';
const held: Memory = { pr: 41, checkpointHead: 'abc123', reviewVerdict: 'concerns', reviewOutcome: concerns };

const tickets: Ticket[] = [
  ticket(1, 'Add dark mode to the share sheet', 'draft'),
  ticket(2, 'Keep the cursor position after autosave', 'new'),
  ticket(3, 'Write up: search misses accented words', 'drafting'),
  ticket(4, 'Fix the export button cut off in small windows', 'approved'),
  ticket(5, 'Remember the sidebar width', 'approved', { engine: 'codex' }),
  ticket(6, 'Add tags to search results', 'approved'),
  ticket(7, 'Show word count in the footer', 'approved'),
  ticket(8, 'Undo delete from the toast', 'approved'),
  ticket(9, 'Remember sidebar width again', 'approved'),
  ticket(10, 'Paste images into a note', 'working', { labels: ['factory', 'size:medium'] }),
  ticket(11, 'Stop the list jumping while syncing', 'prOpen'),
  ticket(12, 'Export notes as Markdown', 'prOpen'),
  ticket(13, 'Add keyboard shortcut for new note', 'prOpen'),
  ticket(14, 'Round the corners of code blocks', 'prOpen'),
  ticket(15, 'Sort folders by name', 'prOpen'),
  ticket(16, 'Show a spinner while importing', 'prOpen'),
  ticket(17, 'Sync fails after sleep', 'needsHelp', { reason: 'Factory stopped because `npm test` still fails:\n\n```\n1 failing: sync resumes after sleep\n```\n\nWhat you can do: click **Try again** in Factory.' }),
  ticket(18, 'Rebuild the whole editor toolbar', 'split', { labels: ['factory', 'size:large'] }),
  ticket(19, 'Fix typo on the welcome screen', 'prOpen', { closed: true }),
  ticket(20, 'Add a confetti animation', 'draft', { closed: true }),
];

const memory: Record<number, Memory> = {
  5: { blockedReason: 'Waiting for engine cooldown to expire', blockedAt: now, blockedEngine: 'codex' },
  6: { blockedReason: 'Depends on #4 to be completed', blockedAt: now },
  7: { blockedReason: 'Waiting for overlapping or unknown file scope to finish', blockedAt: now },
  8: { blockedReason: 'Configured attempt limit (5) has been reached' },
  9: { blockedReason: 'Duplicate of #5; not scheduling a second implementation' },
  11: { ...held, pr: 31, reviewRepairStatus: 'running' },
  12: { ...held, pr: 32, reviewRepairStatus: 'manual', blockedReason: 'A reviewer found a real bug the repair did not fix. Fix again recommended.' },
  13: { pr: 33, checkpointHead: 'def456', reviewRepairStatus: 'review-pending', extraReviewHeads: ['def456'], blockedReason: 'Configured output budget (20000 tokens) has been reached' },
  14: {
    pr: 34, checkpointHead: 'aaa111', reviewVerdict: 'clean', reviewedSha: 'aaa111',
    actionRequired: {
      id: 'fixture-approval', kind: 'approve-impact', pr: 34, head: 'aaa111',
      reason: 'This change affects deployment controls.',
      tried: 'Factory completed the review and GitHub checks.',
      next: 'Factory checks this head again before merging.',
      request: 'Review and acknowledge the impact in Factory.',
    },
  },
  15: { ...held, pr: 35 },
  16: { pr: 36, checkpointHead: 'bbb222', reviewVerdict: 'clean', reviewedSha: 'bbb222', ciWait: { head: 'bbb222', since: now - 14 * 60_000 } },
  19: { pr: 30, outcome: 'merged', outcomeRecorded: true, mergedAt: now - 3_600_000 },
};

const usage = (paidAttempts: number, output: number | null): Usage => ({
  paidAttempts, retries: 1,
  totals: { inputTokens: output === null ? null : output * 9, outputTokens: output, cacheReadTokens: null },
  limits: { attempts: 5, output: 20000 },
});

const settings: Settings = {
  autoApprove: false, autoMerge: true, pollSeconds: 60, shortcut: 'Control+Alt+F', defaultEngine: 'claude', fixerPaused: false,
  openAtLogin: false, selfUpdate: false, showInDock: false, parallelTickets: 2, fullLocalChecks: false, fastModel: 'haiku', normalModel: 'sonnet',
  complexModel: '', plannerModel: 'opus', codexFastModel: '', codexNormalModel: 'gpt-6.2-sol', codexPlannerModel: '',
  codexEffort: 'medium', codexPinSeen: {}, ticketOutputBudget: 20000, ticketAttemptLimit: 5,
  usageReservePercent: 15, providerReservePercent: {}, providerOutputBudget: { claude: 40000, codex: 40000 }, conserveUsage: false, conserveReservePercent: 30, engineRemainingPercent: {}, allowAlternateEngine: false, requireDiffReview: true, followUpDailyLimit: 3, customEngines: [],
};

const appInfo = (id: string, name: string, repo: string, status: AppInfo['status']): AppInfo => ({
  id, name, repo, isFactory: false, status, path: `/Users/demo/${id}`, runCommand: 'npm run dev', branch: 'main', autoPull: true, engine: null, checkCommand: '',
  check: { at: now, status: 'up-to-date', reason: null },
});

const engines: Engine[] = [
  { id: 'claude', name: 'Claude Code', builtIn: true, canDraft: true, installed: true },
  { id: 'codex', name: 'Codex', builtIn: true, canDraft: true, installed: true },
  { id: 'aider', name: 'Aider', builtIn: true, canDraft: false, installed: false },
];

export function install() {
  const log: LogEntry[] = ['· #10: Preparing a clean copy of the repo', '$ npm test', '· #10: Claude Code is fixing it'].map((line) => ({ t: now, line }));
  const appLog: LogEntry[] = [
    { t: now, kind: 'factory', line: 'Starting: npm run dev' },
    { t: now, kind: 'install', line: 'added 412 packages in 9s' },
    { t: now, kind: 'app', line: 'Local: http://localhost:5173/' },
  ];
  let state: FactoryState = {
    apps: [appInfo('notes', 'Notes', REPO, 'running'), appInfo('timer', 'Focus Timer', 'demo/timer', 'stopped')],
    selectedAppId: 'notes',
    runningBuild: { version: '0.1.0', packaged: true },
    updater: {
      available: true, revision: '0.2.0', mode: 'release', error: true, message: 'Update staging failed.',
      health: { phase: 'failed', installed: '0.1.0', checkedAt: now, failure: { step: 'stage', code: 'step-failed', at: now } },
    },
    settings,
    canOpenAtLogin: true,
    isMac: true,
    screenPermission: 'granted',
    shortcutError: null,
    tickets: {
      notes: { items: tickets, error: null, at: now },
      timer: { items: [ticket(1, 'Play a sound when the timer ends', 'draft')], error: null, at: now },
    },
    pendingTickets: [{ id: 'p1', appId: 'notes', title: 'The header overlaps the search box', step: 'Writing up the ticket' }],
    fixer: {
      ciStatus: { [`${REPO}#16`]: { pr: 36, head: 'bbb222', at: now, state: 'pending', notStarted: true } },
      codex: { known: true, models: ['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6-luna'], best: 'gpt-6.3-astra', unavailable: false,
        notices: [{ from: 'gpt-5.6-terra', to: 'gpt-6.3-astra', message: 'Model gpt-5.6-terra is no longer available, using gpt-6.3-astra' }],
        newer: [{ key: 'codexNormalModel', from: 'gpt-6.2-sol', to: 'gpt-6.3-astra' }] },
      modelSummary: [{ engine: 'codex', model: 'gpt-6.3-astra', runs: 12, tickets: 5, mergedFirstTry: 0.6, averageRepairs: 0.8, outputTokens: 48200 }],
      cooldowns: { codex: new Date(now).setHours(24, 33, 0, 0) },
      providers: {
        claude: { output: 14200, windows: [
          { name: 'five_hour', remaining: 62.5, at: now, resetsAt: now + 7_200_000, fresh: true },
          { name: 'seven_day', remaining: 23, at: now, resetsAt: now + 172_800_000, fresh: true },
          { name: 'seven_day_sonnet', remaining: 65, at: now, resetsAt: now + 172_800_000, fresh: true },
        ] },
        codex: { output: 0, windows: [
          { name: 'codex · 300 min', remaining: 80, at: now - 180_000, resetsAt: null, fresh: false },
        ] },
      },
      jobs: [{ appId: 'notes', repo: REPO, number: 10, title: 'Paste images into a note', engine: 'Claude Code', step: 'Running local checks', phase: 'local-checks' }],
      lastError: null,
      log,
      usage: { [`${REPO}#8`]: usage(5, 14200), [`${REPO}#12`]: usage(4, 9800), [`${REPO}#17`]: usage(3, null) },
      memory: Object.fromEntries(Object.entries(memory).map(([n, m]) => [`${REPO}#${n}`, m])),
    },
  };

  const listeners = new Set<(s: FactoryState) => void>();
  const update = (change: (next: FactoryState) => void) => {
    state = structuredClone(state);
    change(state);
    listeners.forEach((listener) => listener(state));
  };
  const wait = () => new Promise((resolve) => setTimeout(resolve, 400));
  const editTicket = (appId: string, number: number, patch: Partial<Ticket>) =>
    update((s) => Object.assign(s.tickets![appId].items.find((t) => t.number === number)!, patch));
  const setStatus = (appId: string, status: AppInfo['status']) =>
    update((s) => { s.apps.find((a) => a.id === appId)!.status = status; });

  const channels: Record<string, (...args: any[]) => unknown> = {
    'engines:list': () => [...engines, ...state.settings.customEngines.map((c) => ({ id: c.id, name: c.name || c.id, builtIn: false, canDraft: true, installed: true }))],
    'engines:gh': () => ({ login: 'demo' }),
    'setup:check': () => ({ git: 'ready', github: { status: 'login' }, engines: { claude: 'missing', codex: 'ready' }, engine: null }),
    // Open feedback.html#permission or feedback.html#capture to review the notices.
    'feedback:init': () => ({
      screenshot: null, apps: state.apps, defaultAppId: state.selectedAppId,
      autoApprove: state.settings.autoApprove,
      screenNotice: location.hash === '#permission' ? 'blocked' : location.hash === '#capture' ? 'intro' : null,
    }),
    'feedback:pretty': () => '⌃⌥F',
    'tickets:approve': (appId, n) => editTicket(appId, n, { state: 'approved' }),
    'tickets:edit': (appId, n, fields) => editTicket(appId, n, fields),
    'tickets:engine': (appId, n, engine) => editTicket(appId, n, { engine: engine || null }),
    'tickets:close': (appId, n) => editTicket(appId, n, { closed: true }),
    'tickets:tidy-all': () => [],
    'fixer:preview-updater-report': () => ({
      id: 'fixture-updater', repo: 'joshhatchard/factory-new', title: 'Factory updater failure: Preparing the candidate',
      body: 'Factory version: 0.1.0\nFailed step: Preparing the candidate\nReason code: step-failed',
      duplicate: null, lookupFailed: false,
    }),
    'fixer:run-again': (appId, n) => {
      update((s) => { delete s.fixer!.memory[`${REPO}#${n}`]?.blockedReason; });
      editTicket(appId, n, { state: 'approved' });
      return { ok: true };
    },
    'fixer:fix-again': (_appId, n, note) => {
      update((s) => {
        const mem = s.fixer!.memory[`${REPO}#${n}`];
        mem.reviewRepairStatus = note === undefined ? 'review-pending' : 'running';
        delete mem.blockedReason;
      });
      return { ok: true };
    },
    // Always refuses, so the inline error can be reviewed.
    'fixer:acknowledge-impact': () => ({ error: 'GitHub checks are still running.' }),
  };

  const api: FactoryApi = {
    state: async () => state,
    logs: async (id) => (id === 'notes' ? appLog : []),
    addApp: async () => null,
    updateApp: async (id, patch) => update((s) => { Object.assign(s.apps.find((a) => a.id === id)!, patch); }),
    removeApp: async (id) => update((s) => { s.apps = s.apps.filter((a) => a.id !== id); }),
    selectApp: async () => {},
    startApp: async (id) => setStatus(id, 'running'),
    stopApp: async (id) => setStatus(id, 'stopped'),
    restartApp: async (id) => setStatus(id, 'running'),
    checkApp: async () => {},
    revealApp: async () => {},
    setSetting: async (key, value) => update((s) => { s.settings[key] = value; }),
    openUrl: async (url) => void window.open(url, '_blank', 'noopener'),
    quit: async () => {},
    invoke: async <T>(channel: string, ...args: unknown[]) => {
      await wait();
      return channels[channel]?.(...args) as T;
    },
    onState: (callback) => {
      listeners.add(callback);
      return () => void listeners.delete(callback);
    },
    onLog: (callback) => {
      let n = 0;
      const timer = setInterval(() => callback({ id: 'notes', entry: { t: Date.now(), kind: 'app', line: `GET /notes 200 (${++n})` } }), 3000);
      return () => clearInterval(timer);
    },
    on: () => () => {},
  };
  window.factory = api;
}
