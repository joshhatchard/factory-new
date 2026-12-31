// Wires the fix loop into the app: tray switches, IPC and state.
const { ipcMain, Notification } = require('electron');
const { Fixer } = require('./fixer');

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
  fixer.on('change', broadcast);
  fixer.on('log', (entry) => ctx.send('fixer:log', entry));
  const notify = (title, body) => Notification.isSupported() && new Notification({ title, body, silent: true }).show();
  fixer.on('pr', ({ issue, pr }) => notify(`PR #${pr.number} ready`, `Fix for #${issue.number}: ${issue.title}`));
  fixer.on('merged', ({ app, issue }) => {
    notify(`Merged fix for #${issue.number}`, `${app.name} will restart on the new code`);
    setTimeout(() => ctx.manager.check(app.id), 5000);
  });

  ipcMain.handle('fixer:log', () => fixer.log);
  ipcMain.handle('fixer:tick', () => fixer.tick());
  // Ticket buttons. Expected refusals come back as { error } for the window to show.
  const onTicket = (channel, action) => ipcMain.handle(channel, async (_e, appId, number, arg) => {
    const app = getConfig().apps.find((a) => a.id === appId);
    if (!app?.repo) return { error: 'This app has no GitHub repo set.' };
    try { await action(app, Number(number), arg); return { ok: true }; } catch (err) { return { error: err.message }; }
  });
  onTicket('fixer:run-again', (app, n) => fixer.runAgain(app, n));
  onTicket('fixer:fix-again', (app, n, note) => fixer.fixAgain(app, n, note));
  onTicket('fixer:merge-anyway', (app, n, sha) => fixer.mergeAnyway(app, n, sha));

  const toggle = (key) => () => {
    getConfig().settings[key] = !getConfig().settings[key];
    saveConfig();
    if (key !== 'fixerPaused' || !getConfig().settings[key]) fixer.tick().catch(() => {});
  };

  fixer.start();
  require('electron').app.on('will-quit', () => fixer.stop());

  return {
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
      if (['autoMerge', 'fixerPaused'].includes(key)) fixer.tick().catch(() => {});
    },
  };
}

module.exports = { setup };
