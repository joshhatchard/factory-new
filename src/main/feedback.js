// Feedback shortcut, the comment window, and the tickets IPC.
const { BrowserWindow, globalShortcut, ipcMain, Notification } = require('electron');
const path = require('node:path');
const { captureRegion } = require('./capture');
const { makeGh } = require('./github');
const { TicketService } = require('./ticketService');
const engines = require('./engines');

function setup(ctx) {
  const { getConfig, broadcast, dataDir } = ctx;
  const gh = makeGh();
  const service = new TicketService({ getConfig, gh, dataDir });
  service.on('change', broadcast);
  service.on('warn', (msg) => notify('Factory', msg));
  ctx.tickets = service;
  ctx.gh = gh;

  let popup = null;
  let pendingShot = null;
  let capturing = false;
  let shortcutError = null;

  function notify(title, body) {
    if (Notification.isSupported()) new Notification({ title, body, silent: true }).show();
  }

  async function startFeedback() {
    if (capturing) return;
    capturing = true;
    try {
      for (const w of BrowserWindow.getAllWindows()) if (w.isVisible()) w.hide();
      const shot = await captureRegion(path.join(dataDir, 'captures'));
      openPopup(shot);
    } finally {
      capturing = false;
    }
  }

  function openPopup(shot) {
    pendingShot = shot;
    if (popup && !popup.isDestroyed()) popup.close();
    popup = new BrowserWindow({
      width: 520,
      height: shot ? 620 : 360,
      title: 'Give feedback',
      alwaysOnTop: true,
      resizable: true,
      minimizable: false,
      fullscreenable: false,
      autoHideMenuBar: true,
      backgroundColor: '#111113',
      webPreferences: { preload: path.join(__dirname, '..', 'preload.js'), contextIsolation: true, nodeIntegration: false },
    });
    popup.loadFile(path.join(__dirname, '..', 'renderer', 'feedback.html'));
    popup.on('closed', () => (popup = null));
  }

  function registerShortcut() {
    globalShortcut.unregisterAll();
    const accel = getConfig().settings.shortcut;
    shortcutError = null;
    try {
      if (!globalShortcut.register(accel, startFeedback)) shortcutError = `Shortcut ${accel} is taken by another app`;
    } catch (err) {
      shortcutError = `Shortcut ${accel} is not valid`;
    }
  }

  ipcMain.handle('feedback:start', () => startFeedback());
  ipcMain.handle('feedback:init', () => {
    const cfg = getConfig();
    const running = cfg.apps.find((a) => ctx.manager.status(a.id) === 'running');
    return {
      screenshot: pendingShot,
      apps: cfg.apps.map((a) => ({ id: a.id, name: a.name, repo: a.repo })),
      defaultAppId: running?.id || cfg.selectedAppId,
      autoApprove: cfg.settings.autoApprove,
    };
  });
  ipcMain.handle('feedback:submit', async (_e, { appId, comment, includeScreenshot }) => {
    const shot = includeScreenshot ? pendingShot : null;
    pendingShot = null;
    popup?.close();
    try {
      const issue = await service.file({ appId, comment, screenshotPath: shot });
      const state = getConfig().settings.autoApprove ? 'approved and queued' : 'waiting for your approval';
      notify(`Ticket #${issue.number} filed`, `${issue.title} (${state})`);
    } catch (err) {
      notify('Could not file ticket', err.message);
    }
  });
  ipcMain.handle('feedback:cancel', () => {
    pendingShot = null;
    popup?.close();
  });

  ipcMain.handle('tickets:refresh', (_e, appId) => (appId ? service.refresh(appId) : service.refreshAll()));
  ipcMain.handle('tickets:approve', (_e, appId, n) => service.approve(appId, n));
  ipcMain.handle('tickets:retry', (_e, appId, n) => service.retry(appId, n));
  ipcMain.handle('tickets:edit', (_e, appId, n, fields) => service.edit(appId, n, fields));
  ipcMain.handle('tickets:engine', (_e, appId, n, engineId) => service.setEngine(appId, n, engineId));
  ipcMain.handle('tickets:close', (_e, appId, n) => service.close(appId, n));
  ipcMain.handle('engines:list', async () => {
    const custom = getConfig().settings.customEngines;
    service.installedCache = null;
    const have = await service.engineInstalled();
    return engines.list(custom).map((e) => ({ ...e, installed: !!have[e.id] }));
  });
  ipcMain.handle('engines:gh', async () => ({ login: await gh.login() }));

  registerShortcut();
  service.refreshAll();
  if (process.env.FACTORY_DEV_FEEDBACK) setTimeout(startFeedback, 1500); // for UI checks
  const timer = setInterval(() => service.refreshAll(), 60 * 1000);
  require('electron').app.on('will-quit', () => {
    clearInterval(timer);
    globalShortcut.unregisterAll();
  });

  return {
    menuItems: () => [{ label: 'Give feedback…', accelerator: getConfig().settings.shortcut, click: startFeedback }],
    state: () => ({ ...service.state(), shortcutError }),
    onSettings: (key) => {
      if (key === 'shortcut') registerShortcut();
      if (key === 'customEngines') service.installedCache = null;
    },
  };
}

module.exports = { setup };
