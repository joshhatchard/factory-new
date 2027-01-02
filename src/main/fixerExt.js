// Wires the fix loop into the app: tray switches, IPC and state.
const { app: electronApp, ipcMain, Notification } = require('electron');
const { Fixer } = require('./fixer');
const { FactoryReports } = require('./factoryReports');
const { ActionNotifications } = require('./actionNotifications');
const { surface, report } = require('./errors');

function setup(ctx) {
  const { getConfig, saveConfig, broadcast, dataDir } = ctx;
  if (!ctx.tickets) throw new Error('fixer needs the feedback module loaded first');
  const fixer = new Fixer({
    getConfig,
    gh: ctx.gh,
    dataDir,
    tickets: ctx.tickets,
    ledger: ctx.tickets.ledger,
    providerUsage: ctx.tickets.providerUsage,
    installed: () => ctx.tickets.engineInstalled(),
    // ProjectBrain in Fixer is updated from changed files; do not spend an
    // agent run on periodic whole-repository summaries.
    briefs: null,
  });
  fixer.updateHeld = ctx.updateHeld;
  const reports = new FactoryReports({ gh: ctx.gh, version: electronApp.getVersion() });
  ctx.cancelTicket = (appId, number) => {
    const app = getConfig().apps.find((a) => a.id === appId);
    if (!app?.repo || !Number.isSafeInteger(number) || number < 1) throw new Error('Choose a valid ticket to cancel.');
    return fixer.cancel(app, number);
  };
  let manual = 0;
  const alerts = new ActionNotifications({
    app: electronApp, Notification, dataDir,
    onError: (message) => console.warn(message),
    navigate: ({ appId, ticket, repo }) => {
      if (!ticket) ctx.showWindow('health');
      else if (getConfig().apps.some((app) => app.id === appId && app.repo === repo)) {
        ctx.showWindow(`tickets?app=${encodeURIComponent(appId)}&ticket=${ticket}`);
      }
    },
  });
  fixer.on('change', broadcast);
  fixer.on('change', () => {
    if (!fixer.choosing && !ctx.isQuitting()) alerts.poll(getConfig().apps, fixer.memory, fixer.alert);
  });
  fixer.on('log', (entry) => ctx.send('fixer:log', entry));
  fixer.on('merged', ({ app }) => {
    setTimeout(() => ctx.manager.check(app.id), 5000);
  });

  ipcMain.handle('fixer:log', () => fixer.log);
  ipcMain.handle('fixer:tick', () => fixer.tick());
  ipcMain.handle('fixer:preview-report', (event, appId, number) => {
    const app = getConfig().apps.find((a) => a.id === appId);
    const key = `${app?.repo}#${number}`;
    if (ctx.tickets.issues[appId]?.items?.some((ticket) => ticket.number === number && ticket.closed)) {
      throw new Error('This ticket is closed.');
    }
    return reports.preview(event.sender, { repo: app?.repo, number, memory: fixer.memory[key], workerLive: fixer.jobs.has(key) });
  });
  ipcMain.handle('fixer:preview-updater-report', (event) => reports.previewUpdater(event.sender, ctx.updaterHealth?.()));
  ipcMain.handle('fixer:submit-report', async (event, fields) => {
    if (ctx.updateHeld()) throw new Error('Factory is preparing to update.');
    manual++;
    try { return await reports.submit(event.sender, fields); }
    finally { manual--; }
  });
  // Ticket buttons. Expected refusals come back as { error } for the window to show.
  const onTicket = (channel, action, allowed = () => true) => ipcMain.handle(channel, async (event, appId, number, arg) => {
    if (!allowed(event)) return { error: 'Open this action in the Factory window.' };
    const app = getConfig().apps.find((a) => a.id === appId);
    if (!app?.repo) return { error: 'This app has no GitHub repo set.' };
    if (ctx.updateHeld()) return { error: 'Factory is preparing to update.' };
    manual++;
    try { await action(app, Number(number), arg); return { ok: true }; }
    catch (err) { return { error: surface(err, `Factory action ${channel} on ticket #${number}`).message }; }
    finally { manual--; }
  });
  onTicket('fixer:run-again', (app, n) => fixer.runAgain(app, n));
  onTicket('fixer:fix-again', (app, n, note) => fixer.fixAgain(app, n, note));
  onTicket('fixer:acknowledge-impact', (app, n, id) => fixer.acknowledgeImpact(app, n, id), ctx.isMainWindowSender);

  const tick = () => fixer.tick().catch((err) => report(err, { what: 'Starting ticket work', retries: true }));
  const toggle = (key) => () => {
    getConfig().settings[key] = !getConfig().settings[key];
    saveConfig();
    if (key !== 'fixerPaused' || !getConfig().settings[key]) tick();
  };

  electronApp.on('will-quit', () => fixer.stop());

  return {
    start: () => fixer.start(),
    updateBusy: () => manual || fixer.choosing || fixer.inflight.size || fixer.jobs.size || fixer.releasingClaims,
    menuItems: () => {
      const s = getConfig().settings;
      return [
        ...[...fixer.jobs.values()].map((j) => ({ label: `Fixing #${j.number}: ${j.step}`, enabled: false })),
        { label: 'Auto-approve tickets', type: 'checkbox', checked: !!s.autoApprove, click: toggle('autoApprove') },
        { label: 'Auto-merge fixes', type: 'checkbox', checked: !!s.autoMerge, click: toggle('autoMerge') },
        { label: 'Pause fixing', type: 'checkbox', checked: !!s.fixerPaused, click: toggle('fixerPaused') },
      ];
    },
    state: () => fixer.state(),
    onSettings: (key) => {
      if (['autoMerge', 'fixerPaused'].includes(key) || /^codex\w+Model$/.test(key)) tick();
    },
  };
}

module.exports = { setup };
