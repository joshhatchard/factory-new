// Electron entry point: menu-bar icon, main window, and wiring.
const { app, BrowserWindow, Tray, Menu, ipcMain, dialog, nativeImage, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const config = require('./config');
const git = require('./git');
const { loadShellPath } = require('./shell');
const { AppManager } = require('./appManager');

// Same data folder whether run with `npm start` or as Factory.app.
app.setName('Factory');
app.setPath('userData', path.join(app.getPath('appData'), 'Factory'));

const log = require('./log');
log.setup(app);

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  console.log('Another Factory is already running; asking it to show its window.');
  app.quit();
}

let cfg;
let configFile;
let tray;
let mainWindow;
let manager;

const extensions = []; // later modules hook in here: {menuItems(), state(), onReady()}

function saveConfig() {
  config.save(configFile, cfg);
  broadcast();
}

function state() {
  const base = {
    apps: cfg.apps.map((a) => ({ ...a, status: manager.status(a.id), check: manager.checks[a.id] || null })),
    selectedAppId: cfg.selectedAppId,
    settings: cfg.settings,
    canOpenAtLogin: canOpenAtLogin(),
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

function applyOpenAtLogin() {
  if (canOpenAtLogin()) app.setLoginItemSettings({ openAtLogin: !!cfg.settings.openAtLogin });
}

function updateTray() {
  if (!tray) return;
  tray.setTitle(trayGlyph());
  const appItems = cfg.apps.map((a) => {
    const status = manager.status(a.id);
    return {
      label: `${a.name}  ·  ${status}`,
      submenu: [
        status === 'running'
          ? { label: 'Stop', click: () => manager.stop(a.id) }
          : { label: 'Start', click: () => selectAndStart(a.id) },
        { label: 'Restart', enabled: status === 'running', click: () => manager.restart(a.id) },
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
  cfg.selectedAppId = id;
  saveConfig();
  manager.start(id);
}

function showWindow(tab) {
  if (typeof tab !== 'string') tab = '';
  if (process.platform === 'darwin') app.focus({ steal: true });
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (tab) mainWindow.webContents.send('tab', tab);
    mainWindow.show();
    mainWindow.focus();
    return;
  }
  mainWindow = new BrowserWindow({
    width: 960,
    height: 680,
    title: 'Factory',
    backgroundColor: '#111113',
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, '..', 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'), { hash: tab || '' });
  mainWindow.on('closed', () => (mainWindow = null));
}

async function addApp() {
  const res = await dialog.showOpenDialog({ title: 'Choose an app folder', properties: ['openDirectory'] });
  if (res.canceled || !res.filePaths[0]) return null;
  const dir = res.filePaths[0];
  let pkg = null;
  try { pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')); } catch {}
  const entry = config.normalizeApp({
    path: dir,
    name: (pkg && pkg.productName) || path.basename(dir),
    repo: await git.repoSlug(dir),
    runCommand: config.guessRunCommand(pkg),
  });
  cfg.apps.push(entry);
  if (!cfg.selectedAppId) cfg.selectedAppId = entry.id;
  saveConfig();
  return entry;
}

function registerIpc() {
  ipcMain.handle('state', () => state());
  ipcMain.handle('logs', (_e, id) => manager.runner(id)?.logs || []);
  ipcMain.handle('app:add', () => addApp());
  ipcMain.handle('app:update', (_e, id, patch) => {
    const a = cfg.apps.find((x) => x.id === id);
    if (!a) return;
    const allowed = ['name', 'runCommand', 'branch', 'autoPull', 'repo', 'engine', 'checkCommand'];
    for (const k of allowed) if (k in patch) a[k] = patch[k];
    Object.assign(a, config.normalizeApp(a));
    saveConfig();
  });
  ipcMain.handle('app:remove', async (_e, id) => {
    await manager.remove(id);
    cfg.apps = cfg.apps.filter((a) => a.id !== id);
    if (cfg.selectedAppId === id) cfg.selectedAppId = cfg.apps[0]?.id ?? null;
    saveConfig();
  });
  ipcMain.handle('app:select', (_e, id) => { cfg.selectedAppId = id; saveConfig(); });
  ipcMain.handle('app:start', (_e, id) => selectAndStart(id));
  ipcMain.handle('app:stop', (_e, id) => manager.stop(id));
  ipcMain.handle('app:restart', (_e, id) => manager.restart(id));
  ipcMain.handle('app:check', (_e, id) => manager.check(id));
  ipcMain.handle('app:reveal', (_e, id) => {
    const a = cfg.apps.find((x) => x.id === id);
    if (a) shell.openPath(a.path);
  });
  ipcMain.handle('settings:set', (_e, key, value) => {
    if (!(key in config.DEFAULT_SETTINGS)) return;
    cfg.settings[key] = value;
    cfg = config.normalize(cfg);
    saveConfig();
    if (key === 'openAtLogin') applyOpenAtLogin();
    for (const ext of extensions) ext.onSettings?.(key, value);
  });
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
}

app.whenReady().then(async () => {
  try {
    await start();
  } catch (err) {
    console.error('Factory failed to start:', err && err.stack ? err.stack : err);
    dialog.showErrorBox('Factory could not start', `${err && err.message}\n\nDetails are in ${log.path()}`);
  }
});

async function start() {
  if (!gotLock) return;
  if (process.platform === 'darwin') await loadShellPath().catch(() => false);
  if (process.platform === 'darwin' && app.dock) app.dock.hide();
  // Keeps Cmd+C / Cmd+V / Cmd+W working in the windows.
  Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]));
  configFile = path.join(app.getPath('userData'), 'config.json');
  cfg = config.load(configFile);
  manager = new AppManager({ getConfig: () => cfg });
  manager.on('change', broadcast);
  manager.on('log', (id, entry) => mainWindow?.webContents.send('log', { id, entry }));

  registerIpc();
  applyOpenAtLogin();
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
  manager.startWatching();

  if (cfg.selectedAppId) manager.start(cfg.selectedAppId);
  // Always open the window at launch, so there's something to see even if the
  // menu-bar icon is hidden (for example behind the MacBook notch).
  showWindow(process.env.FACTORY_SHOW_WINDOW || '');
  console.log('Factory ready');
}

app.on('second-instance', () => cfg && showWindow());
// Opening Factory again from Applications or Spotlight while it's running.
app.on('activate', () => cfg && showWindow());
app.on('window-all-closed', () => {}); // stay in the menu bar

let quitting = false;
app.on('before-quit', (e) => {
  if (quitting || !manager) return;
  e.preventDefault();
  quitting = true;
  manager.stopWatching();
  manager.stopAll().finally(() => app.quit());
});

module.exports = { extensions };
