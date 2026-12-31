// Feedback shortcut, the comment window, and the tickets IPC.
const { app, BrowserWindow, globalShortcut, ipcMain, Notification, systemPreferences, shell } = require('electron');
const path = require('node:path');
const { captureRegion, screenPermission, canCapture, SCREEN_SETTINGS_URL } = require('./capture');
const { makeGh } = require('./github');
const { TicketService } = require('./ticketService');
const engines = require('./engines');
const { prettyShortcut } = require('./config');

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
  let actions = 0;
  const ticketAction = (fn, allowDraft = false) => async (...args) => {
    if (ctx.updateHeld() && !(allowDraft && popup)) throw new Error("Factory is preparing to update.");
    actions++;
    try { return await fn(...args); } finally { actions--; }
  };
  let shortcutError = null;
  let screenNotice = null;
  let trustScreenAccess = false; // set when the user says it's on; macOS can report it late

  function notify(title, body) {
    if (Notification.isSupported()) new Notification({ title, body, silent: true }).show();
  }

  async function startFeedback({ requestAccess = false } = {}) {
    if (ctx.updateHeld() || capturing) return;
    capturing = true;
    try {
      const permission = screenPermission(systemPreferences);
      console.log(`Feedback started (screen recording: ${permission})`);
      if (!canCapture(permission) && !trustScreenAccess) {
        // Asking again would only bring back the macOS prompt; offer the fix instead.
        screenNotice = 'blocked';
        openPopup(null);
        return;
      }
      if (permission === 'not-determined' && !requestAccess && !trustScreenAccess) {
        screenNotice = 'intro';
        openPopup(null);
        return;
      }
      screenNotice = null;
      popup?.hide();
      const shot = await captureRegion(path.join(dataDir, 'captures'));
      if (!shot && !trustScreenAccess && !canCapture(screenPermission(systemPreferences))) screenNotice = 'blocked';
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
      height: shot ? 620 : screenNotice ? 460 : 360,
      title: 'Give feedback',
      alwaysOnTop: true,
      resizable: true,
      minimizable: false,
      fullscreenable: false,
      autoHideMenuBar: true,
      backgroundColor: '#08090a',
      webPreferences: { preload: path.join(__dirname, '..', 'preload.js'), contextIsolation: true, nodeIntegration: false },
    });
    popup.loadFile(path.join(__dirname, '..', 'ui-dist', 'feedback.html'));
    // The window being replaced closes late and must not forget this one.
    const opened = popup;
    opened.on('closed', () => { if (popup === opened) popup = null; });
  }

  function registerShortcut() {
    globalShortcut.unregisterAll();
    const accel = getConfig().settings.shortcut;
    shortcutError = null;
    const pretty = prettyShortcut(accel);
    try {
      if (!globalShortcut.register(accel, startFeedback)) shortcutError = `${pretty} is taken by another app. Pick another shortcut in Settings.`;
    } catch (err) {
      shortcutError = `${pretty || 'That'} is not a valid shortcut. Pick another in Settings.`;
    }
    if (shortcutError) {
      console.error(`Feedback shortcut: ${shortcutError}`);
      notify('Feedback shortcut not working', `${shortcutError} You can still use Give feedback in the menu bar.`);
    }
    broadcast();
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
      screenNotice,
    };
  });
  ipcMain.handle('feedback:submit', ticketAction(async (_e, { appId, comment, includeScreenshot }) => {
    const shot = includeScreenshot ? pendingShot : null;
    pendingShot = null;
    popup?.close();
    try {
      const issue = await service.file({ appId, comment, screenshotPath: shot });
      if (!issue) return;
      const state = getConfig().settings.autoApprove ? 'approved and queued' : 'waiting for your approval';
      notify(`Ticket #${issue.number} filed`, `${issue.title} (${state})`);
    } catch (err) {
      notify('Could not file ticket', err.message);
    }
  }, true));
  ipcMain.handle('feedback:cancel', () => {
    pendingShot = null;
    popup?.close();
  });

  ipcMain.handle('tickets:refresh', ticketAction((_e, appId) => (appId ? service.refresh(appId) : service.refreshAll())));
  ipcMain.handle('tickets:approve', ticketAction((_e, appId, n) => service.approve(appId, n)));
  ipcMain.handle('tickets:retry', ticketAction((_e, appId, n) => service.retry(appId, n)));
  ipcMain.handle('tickets:edit', ticketAction((_e, appId, n, fields) => service.edit(appId, n, fields)));
  ipcMain.handle('tickets:engine', ticketAction((_e, appId, n, engineId) => service.setEngine(appId, n, engineId)));
  ipcMain.handle('tickets:tidy', ticketAction((_e, appId, n) => service.tidy(appId, n)));
  ipcMain.handle('tickets:tidy-all', ticketAction((_e, appId) => service.tidyAll(appId)));
  ipcMain.handle('tickets:close', ticketAction((_e, appId, n) => ctx.cancelTicket(appId, Number(n))));
  ipcMain.handle('engines:list', async () => {
    const custom = getConfig().settings.customEngines;
    service.installedCache = null;
    const have = await service.engineInstalled();
    return engines.list(custom).map((e) => ({ ...e, installed: !!have[e.id] }));
  });
  ipcMain.handle('feedback:screen-settings', () => shell.openExternal(SCREEN_SETTINGS_URL));
  ipcMain.handle('feedback:request-screen', () => startFeedback({ requestAccess: true }));
  ipcMain.handle('feedback:try-anyway', async () => {
    trustScreenAccess = true;
    popup?.close();
    await startFeedback();
  });
  ipcMain.handle('feedback:relaunch', () => {
    if (ctx.updateHeld()) return;
    app.relaunch();
    app.quit(); // stops running apps first
  });
  ipcMain.handle('feedback:pretty', (_e, accel) => prettyShortcut(accel));
  ipcMain.handle('engines:gh', async () => ({ login: await gh.login() }));

  let timer;
  const refresh = ticketAction(() => service.refreshAll());
  const poll = () => { if (!ctx.updateHeld()) void refresh(); };

  require('electron').app.on('will-quit', () => {
    clearInterval(timer);
    globalShortcut.unregisterAll();
  });

  return {
    start() {
      registerShortcut();
      poll();
      if (process.env.FACTORY_DEV_FEEDBACK) setTimeout(startFeedback, 1500);
      timer = setInterval(poll, 60 * 1000);
    },
    updateBusy: () => !!popup || capturing || actions || service.refreshes.size,
    menuItems: () => [
      { label: `Give feedback…  ${shortcutError ? '' : prettyShortcut(getConfig().settings.shortcut)}`.trim(), click: startFeedback },
      ...(shortcutError ? [{ label: `⚠ Shortcut not working: open Settings`, click: () => ctx.showWindow('settings') }] : []),
    ],
    state: () => ({ ...service.state(), shortcutError, screenPermission: screenPermission(systemPreferences) }),
    onSettings: (key) => {
      if (key === 'shortcut') registerShortcut();
      if (key === 'customEngines') service.installedCache = null;
    },
  };
}

module.exports = { setup };
