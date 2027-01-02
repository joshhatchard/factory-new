// Feedback shortcut, the comment window, and the tickets IPC.
const { app, BrowserWindow, globalShortcut, ipcMain, Notification, systemPreferences, shell } = require('electron');
const path = require('node:path');
const { captureRegion, screenPermission, canCapture, SCREEN_SETTINGS_URL } = require('./capture');
const { makeGh } = require('./github');
const { TicketService } = require('./ticketService');
const engines = require('./engines');
const { prettyShortcut } = require('./config');
const { report, note } = require('./errors');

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
  let submitting = false;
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

  function draftWindow(event) {
    if (!popup || popup.webContents !== event.sender) throw new Error('The feedback draft is no longer open.');
    return popup;
  }

  async function attachScreenshot(event, { requestAccess = false, tryAnyway = false } = {}) {
    const window = draftWindow(event);
    if (capturing || submitting) throw new Error('Finish the current feedback action first.');
    if (tryAnyway) trustScreenAccess = true;
    const permission = screenPermission(systemPreferences);
    if (!canCapture(permission) && !trustScreenAccess) {
      screenNotice = 'blocked';
      return attachment();
    }
    if (permission === 'not-determined' && !requestAccess && !trustScreenAccess) {
      screenNotice = 'intro';
      return attachment();
    }

    capturing = true;
    screenNotice = null;
    try {
      window.hide();
      const shot = await captureRegion(path.join(dataDir, 'captures'));
      if (shot) pendingShot = shot;
      if (!shot && !trustScreenAccess && !canCapture(screenPermission(systemPreferences))) screenNotice = 'blocked';
      return attachment();
    } catch (err) {
      if (trustScreenAccess || canCapture(screenPermission(systemPreferences))) throw err;
      screenNotice = 'blocked';
      return attachment();
    } finally {
      capturing = false;
      if (!window.isDestroyed()) {
        window.show();
        window.focus();
      }
    }
  }

  function attachment() {
    return { screenshot: pendingShot, screenNotice };
  }

  async function startFeedback() {
    if (popup) {
      if (!capturing) {
        popup.show();
        popup.focus();
      }
      return;
    }
    if (ctx.updateHeld()) return;
    const opened = popup = new BrowserWindow({
      width: 520,
      height: 460,
      title: 'Give feedback',
      alwaysOnTop: true,
      resizable: true,
      minimizable: false,
      fullscreenable: false,
      autoHideMenuBar: true,
      backgroundColor: '#08090a',
      webPreferences: { preload: path.join(__dirname, '..', 'preload.js'), contextIsolation: true, nodeIntegration: false },
    });
    opened.on('close', (event) => {
      if (capturing || submitting) event.preventDefault();
    });
    opened.on('closed', () => {
      popup = null;
      pendingShot = null;
      screenNotice = null;
    });
    try {
      await opened.loadFile(path.join(__dirname, '..', 'ui-dist', 'feedback.html'));
    } catch (err) {
      if (opened.isDestroyed()) return;
      opened.close();
      throw err;
    }
  }

  function startFromMenu() {
    void startFeedback().catch((err) => notify('Could not open feedback', report(err, { what: 'Opening feedback' }).message));
  }

  function registerShortcut() {
    globalShortcut.unregisterAll();
    const accel = getConfig().settings.shortcut;
    shortcutError = null;
    const pretty = prettyShortcut(accel);
    try {
      if (!globalShortcut.register(accel, startFromMenu)) shortcutError = `${pretty} is taken by another app. Pick another shortcut in Settings.`;
    } catch (err) {
      shortcutError = `${pretty || 'That'} is not a valid shortcut. Pick another in Settings.`;
      note(shortcutError, err, { what: 'Registering the feedback shortcut' });
    }
    if (shortcutError) {
      console.error(`Feedback shortcut: ${shortcutError}`);
      notify('Feedback shortcut not working', `${shortcutError} You can still use Give feedback in the menu bar.`);
    }
    broadcast();
  }

  ipcMain.handle('feedback:start', () => startFeedback());
  ipcMain.handle('feedback:init', (event) => {
    draftWindow(event);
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
  ipcMain.handle('feedback:submit', ticketAction(async (event, { appId, comment, includeScreenshot }) => {
    const window = draftWindow(event);
    if (capturing || submitting) throw new Error('Finish the current feedback action first.');
    submitting = true;
    let issue;
    try {
      issue = await service.file({ appId, comment, screenshotPath: includeScreenshot ? pendingShot : null });
      if (!Number.isSafeInteger(issue?.number) || issue.number <= 0) {
        throw new Error('GitHub did not confirm a filed ticket.');
      }
    } finally {
      submitting = false;
    }
    window.close();
    notify(`Ticket #${issue.number} filed`, issue.title || 'Feedback filed on GitHub.');
  }, true));
  ipcMain.handle('feedback:cancel', (event) => draftWindow(event).close());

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
  ipcMain.handle('feedback:attach', (event) => attachScreenshot(event));
  ipcMain.handle('feedback:request-screen', (event) => attachScreenshot(event, { requestAccess: true }));
  ipcMain.handle('feedback:try-anyway', (event) => attachScreenshot(event, { tryAnyway: true }));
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
      if (process.env.FACTORY_DEV_FEEDBACK) setTimeout(startFromMenu, 1500);
      timer = setInterval(poll, 60 * 1000);
    },
    updateBusy: () => !!popup || capturing || actions || service.refreshes.size,
    menuItems: () => [
      { label: `Give feedback…  ${shortcutError ? '' : prettyShortcut(getConfig().settings.shortcut)}`.trim(), click: startFromMenu },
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
