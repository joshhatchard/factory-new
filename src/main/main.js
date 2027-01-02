// Electron entry point: menu-bar icon, main window, and wiring.
const { app, BrowserWindow, Tray, Menu, ipcMain, dialog, nativeImage, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const config = require('./config');
const git = require('./git');
const { loadShellPath } = require('./shell');
const { HELP, checkSetup, projectBranch } = require('./setup');
const { AppManager } = require('./appManager');
const { setup: setupUpdater, startupTrial, updateFiles, clearOrphanMarker } = require('./updater');
const errors = require('./errors');
const { product } = require('../product');

// The installed app and a copy run with `npm start` use separate data
// folders, so they never block each other.
app.setName('Factory');
app.setPath('userData', path.join(app.getPath('appData'), app.isPackaged ? 'Factory' : 'Factory Dev'));

const log = require('./log');
log.setup(app);

const { clearStaleLock } = require('./singleton');
const { shared: codexModels } = require('./codexModels');
console.log(`Single-instance check: ${clearStaleLock(app.getPath('userData'))}`);

const signedUpdates = product.supportsSelfUpdate && app.isPackaged && process.platform === 'darwin';
if (signedUpdates && !process.env.FACTORY_UPDATE_TRIAL) clearOrphanMarker(updateFiles(app.getPath('userData')).marker);
const pending = signedUpdates && !process.env.FACTORY_UPDATE_TRIAL
  && fs.existsSync(updateFiles(app.getPath('userData')).marker);
const gotLock = !pending && app.requestSingleInstanceLock();
if (pending) app.exit(0);
else if (!gotLock) {
  // Either another Factory is running (it will show its window), or the lock
  // was stale and something still held it. Retry once after clearing.
  const why = clearStaleLock(app.getPath('userData'));
  console.log(`Could not get the single-instance lock: ${why}`);
  if (why.startsWith('cleared') && !process.argv.includes('--factory-relaunched')) {
    console.log('Relaunching after clearing the stale lock');
    app.relaunch({ args: [...process.argv.slice(1), '--factory-relaunched'] });
    app.exit(0);
  } else {
    console.log('Another Factory is already running; asking it to show its window, then exiting.');
    app.quit();
  }
}

let cfg;
let configFile;
let tray;
let mainWindow;
let manager;
let quitting = false;
let updateHold = false;
let trialStarting = false;
let appActions = 0;

function appAction(action, { canStop = false } = {}) {
  return async (...args) => {
    if (updateHold && (!canStop || trialStarting)) return null;
    appActions++;
    try { return await action(...args); } finally { appActions--; }
  };
}

const extensions = []; // later modules hook in here: {menuItems(), state(), onReady()}

function saveConfig() {
  if (trialStarting) return;
  config.save(configFile, cfg);
  broadcast();
}

function state() {
  const base = {
    apps: cfg.apps.map((a) => ({
      ...a, status: a.isFactory ? 'running' : manager.status(a.id), check: manager.checks[a.id] || null,
    })),
    selectedAppId: cfg.selectedAppId,
    settings: cfg.settings,
    canOpenAtLogin: canOpenAtLogin(),
    runningBuild: { version: app.getVersion(), packaged: app.isPackaged },
    isMac: process.platform === 'darwin',
  };
  for (const ext of extensions) if (ext.state) Object.assign(base, ext.state());
  return base;
}

function broadcast() {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('state', state());
  updateTray();
}

const trayIconPath = path.join(__dirname, '..', '..', 'assets', 'trayTemplate.png');
const hasTrayIcon = fs.existsSync(trayIconPath);
let trayIconLoaded = false;

function trayGlyph() {
  const statuses = cfg.apps.map((a) => manager.status(a.id));
  const crashed = statuses.includes('crashed');
  if (trayIconLoaded) return crashed ? '!' : ''; // the icon itself is the marker
  if (crashed) return '◆!';
  if (statuses.includes('running')) return '◆';
  return '◇';
}

function canOpenAtLogin() {
  return app.isPackaged && process.platform === 'darwin';
}

function applyDock() {
  if (process.platform !== 'darwin' || !app.dock) return;
  if (cfg.settings.showInDock) app.dock.show().catch?.(() => {});
  else app.dock.hide();
}

function applyOpenAtLogin() {
  if (canOpenAtLogin()) app.setLoginItemSettings({ openAtLogin: !!cfg.settings.openAtLogin });
}

function updateTray() {
  if (!tray) return;
  tray.setTitle(trayGlyph());
  const appItems = cfg.apps.map((a) => {
    if (a.isFactory) return { label: `${a.name}  ·  running`, click: showWindow };
    const status = manager.status(a.id);
    return {
      label: `${a.name}  ·  ${status}`,
      submenu: [
        status === 'running'
          ? { label: 'Stop', click: appAction(() => manager.stop(a.id), { canStop: true }) }
          : { label: 'Start', click: () => selectAndStart(a.id) },
        { label: 'Restart', enabled: status === 'running', click: appAction(() => manager.restart(a.id)) },
        { label: 'Check for updates now', click: () => manager.check(a.id) },
      ],
    };
  });
  const extItems = extensions.flatMap((e) => (e.menuItems ? e.menuItems() : []));
  tray.setContextMenu(
    Menu.buildFromTemplate([
      ...(appItems.length ? appItems : [{ label: 'No apps yet', enabled: false }]),
      { type: 'separator' },
      ...extItems,
      ...(extItems.length ? [{ type: 'separator' }] : []),
      ...(canOpenAtLogin()
        ? [{
            label: 'Open at login',
            type: 'checkbox',
            checked: !!cfg.settings.openAtLogin,
            click: () => { cfg.settings.openAtLogin = !cfg.settings.openAtLogin; applyOpenAtLogin(); saveConfig(); },
          }]
        : []),
      { label: 'Open Factory…', click: showWindow },
      { label: 'Quit Factory', click: () => app.quit() },
    ]),
  );
}

function selectAndStart(id) {
  if (updateHold) return;
  cfg.selectedAppId = id;
  saveConfig();
  manager.start(id);
}

function showWindow(tab) {
  if (typeof tab !== 'string') tab = '';
  if (process.platform === 'darwin') app.focus({ steal: true });
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (tab) mainWindow.webContents.send('tab', tab);
    if (trialStarting) return;
    mainWindow.show();
    mainWindow.focus();
    return;
  }
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 760,
    minWidth: 900,
    minHeight: 600,
    title: 'Factory',
    show: !trialStarting,
    backgroundColor: '#08090a',
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset' } : {}),
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, '..', 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  const loaded = mainWindow.loadFile(path.join(__dirname, '..', 'ui-dist', 'index.html'), { hash: tab || '' });
  loaded.catch((err) => console.error('Factory window failed to load:', err.message));
  mainWindow.on('closed', () => (mainWindow = null));
  return loaded;
}

async function addApp(engine) {
  const guided = !cfg.apps.length && (engine === 'claude' || engine === 'codex');
  const res = await dialog.showOpenDialog({ title: 'Choose an app folder', properties: ['openDirectory'] });
  if (res.canceled || !res.filePaths[0]) return null;
  const dir = res.filePaths[0];
  let pkg = null;
  try { pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')); } catch {}
  const repo = await git.repoSlug(dir);
  const branch = guided ? await projectBranch(repo) : undefined;
  const entry = config.normalizeApp({
    path: dir,
    name: (pkg && pkg.productName) || path.basename(dir),
    repo,
    branch,
    engine: guided && engine !== cfg.settings.defaultEngine ? engine : null,
    runCommand: config.guessRunCommand(pkg),
  });
  cfg.apps.push(entry);
  if (!cfg.selectedAppId) cfg.selectedAppId = entry.id;
  saveConfig();
  return entry;
}

// Every failed window request is logged in full and explained in plain words.
function explainIpcErrors() {
  const handle = ipcMain.handle.bind(ipcMain);
  ipcMain.handle = (channel, listener) => {
    const fail = (err) => { throw errors.surface(err, `Factory action ${channel}`); };
    return handle(channel, (...args) => {
      let result;
      try { result = listener(...args); } catch (err) { fail(err); }
      return typeof result?.then === 'function' ? result.then(undefined, fail) : result;
    });
  };
}

function registerIpc() {
  explainIpcErrors();
  ipcMain.handle('errors:details', (_e, message) => errors.detailsFor(String(message)));
  ipcMain.handle('state', () => state());
  ipcMain.handle('logs', (_e, id) => manager.runner(id)?.logs || []);
  ipcMain.handle('app:add', appAction((_e, engine) => addApp(engine)));
  ipcMain.handle('setup:check', async () => {
    if (!cfg.apps.length && process.platform === 'darwin') await loadShellPath().catch(() => false);
    return checkSetup(cfg);
  });
  ipcMain.handle('setup:help', (_e, tool) => {
    const url = HELP.get(tool);
    if (url) return shell.openExternal(url);
  });
  ipcMain.handle('app:update', (_e, id, patch) => {
    const a = cfg.apps.find((x) => x.id === id);
    if (!a) return;
    const allowed = ['name', 'runCommand', 'branch', 'autoPull', 'repo', 'engine', 'checkCommand'];
    for (const k of allowed) if (k in patch) a[k] = patch[k];
    Object.assign(a, config.normalizeApp(a));
    saveConfig();
  });
  ipcMain.handle('app:remove', appAction(async (_e, id) => {
    await manager.remove(id);
    cfg.apps = cfg.apps.filter((a) => a.id !== id);
    if (cfg.selectedAppId === id) cfg.selectedAppId = cfg.apps[0]?.id ?? null;
    saveConfig();
  }));
  ipcMain.handle('app:select', (_e, id) => { cfg.selectedAppId = id; saveConfig(); });
  ipcMain.handle('app:start', (_e, id) => selectAndStart(id));
  ipcMain.handle('app:stop', appAction((_e, id) => manager.stop(id), { canStop: true }));
  ipcMain.handle('app:restart', appAction((_e, id) => manager.restart(id)));
  ipcMain.handle('app:check', (_e, id) => manager.check(id));
  ipcMain.handle('app:reveal', (_e, id) => {
    const a = cfg.apps.find((x) => x.id === id);
    if (a) shell.openPath(a.path);
  });
  ipcMain.handle('settings:set', (_e, key, value) => {
    if (!(key in config.DEFAULT_SETTINGS)) return;
    cfg.settings[key] = value;
    codexModels.noteChoice(cfg.settings, key);
    cfg = config.normalize(cfg);
    saveConfig();
    if (key === 'openAtLogin') applyOpenAtLogin();
    if (key === 'showInDock') applyDock();
    for (const ext of extensions) ext.onSettings?.(key, value);
  });
  ipcMain.handle('app:quit', () => app.quit());
  ipcMain.handle('open:url', (_e, url) => {
    if (/^https:\/\/github\.com\//.test(url)) shell.openExternal(url);
  });
}

let sharedContext;
function context() {
  if (sharedContext) return sharedContext;
  sharedContext = {
    app,
    getConfig: () => cfg,
    saveConfig,
    broadcast,
    manager,
    showWindow,
    isMainWindowSender: (event) => !!mainWindow && event.sender === mainWindow.webContents
      && event.senderFrame === mainWindow.webContents.mainFrame,
    isQuitting: () => quitting,
    updateHeld: () => updateHold,
    setUpdateHold: (value) => { updateHold = value; },
    updateRunnersActive: () => [...manager.runners.values()].some((runner) => runner.child),
    updateRunningAppIds: () => [...manager.runners.values()].filter((runner) => runner.child).map((runner) => runner.app.id),
    updateRunningApps: () => [...manager.runners.values()].filter((runner) => runner.child).map((runner) => runner.app.name),
    updateIdle: () => appActions === 0 && manager.busy.size === 0 && extensions.every((ext) => !ext.updateBusy?.()),
    send: (channel, payload) => mainWindow?.webContents.send(channel, payload),
    dataDir: app.getPath('userData'),
  };
  return sharedContext;
}

// Feature modules (feedback, fixer) register themselves here as they land.
function loadExtensions() {
  for (const name of ['feedback', 'fixerExt']) {
    const mod = require(`./${name}`);
    extensions.push(mod.setup(context()));
  }
  const updater = setupUpdater(context());
  context().updaterHealth = () => updater.state().updater.health;
  extensions.push(updater);
}

app.whenReady().then(async () => {
  const trialLaunch = !!process.env.FACTORY_UPDATE_TRIAL;
  try {
    await start();
  } catch (err) {
    const failure = errors.report(err, { what: 'Starting Factory' });
    if (trialLaunch) { app.exit(1); return; }
    dialog.showErrorBox('Factory could not start', `${failure.message}\n\nDetails are in ${errors.shortPath(log.path())}`);
  }
});

async function start() {
  if (!gotLock) return;
  const trial = signedUpdates ? await startupTrial(app.getPath('userData')) : null;
  trialStarting = updateHold = !!trial;
  if (process.platform === 'darwin') await loadShellPath().catch(() => false);
  // Keeps Cmd+C / Cmd+V / Cmd+W working in the windows.
  Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]));
  configFile = path.join(app.getPath('userData'), 'config.json');
  cfg = config.load(configFile);
  manager = new AppManager({ getConfig: () => cfg, canCheck: () => !updateHold });
  manager.on('change', broadcast);
  manager.on('log', (id, entry) => mainWindow?.webContents.send('log', { id, entry }));

  registerIpc();
  let icon = hasTrayIcon ? nativeImage.createFromPath(trayIconPath) : nativeImage.createEmpty();
  if (icon.isEmpty()) {
    console.warn(`Tray icon missing at ${trayIconPath}; using a text marker`);
    trayIconLoaded = false;
  } else {
    icon.setTemplateImage(true);
    trayIconLoaded = true;
  }
  tray = new Tray(icon);
  console.log('Menu-bar icon created');
  tray.setToolTip('Factory');
  loadExtensions();
  updateTray();
  // The trial loads the real window while background work is held.
  const rendered = trial && new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ipcMain.off('factory:rendered', ready);
      reject(new Error('Factory window did not finish starting.'));
    }, 30000);
    function ready(event) {
      if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) return;
      clearTimeout(timer);
      ipcMain.off('factory:rendered', ready);
      resolve();
    }
    ipcMain.on('factory:rendered', ready);
  });
  const loaded = showWindow(process.env.FACTORY_SHOW_WINDOW || '');
  if (trial) {
    await Promise.all([loaded, rendered]);
    await trial();
    trialStarting = false;
    mainWindow?.show();
  }
  updateHold = false;
  applyOpenAtLogin();
  applyDock();
  for (const ext of extensions) ext.start?.();
  manager.startWatching();
  // A saved selection is for the window. Starting a managed app requires a Start action.
  console.log('Factory ready');
}

app.on('second-instance', () => cfg && showWindow());
// Opening Factory again from Applications or Spotlight while it's running.
app.on('activate', () => cfg && showWindow());
app.on('window-all-closed', () => {}); // stay in the menu bar

app.on('before-quit', (e) => {
  if (quitting || !manager) return;
  e.preventDefault();
  quitting = true;
  manager.stopWatching();
  manager.stopAll().finally(() => app.quit());
});

module.exports = { extensions };
