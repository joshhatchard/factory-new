// Run with a local Electron runtime on macOS. Starts only this fixture window.
const { app, BrowserWindow, Notification } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ActionNotifications } = require('../src/main/actionNotifications');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-alert-fixture-'));
app.setName('Factory Alert Fixture');
app.setPath('userData', dataDir);
app.setPath('sessionData', dataDir);
app.setAppLogsPath(path.join(dataDir, 'logs'));

app.whenReady().then(() => {
  const window = new BrowserWindow({ width: 510, height: 240 });
  const display = (title, text) => window.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(
    `<meta charset="utf-8"><title>Factory Alert Fixture</title><main style="font: 16px system-ui; margin: 2rem"><h1>${title}</h1><p>${text}</p></main>`,
  ));
  const alerts = new ActionNotifications({
    app, Notification, dataDir,
    onError: console.warn,
    navigate: ({ ticket, pr }) => {
      if (window.isDestroyed()) return;
      void display(`Fixture ticket #${ticket}`, `Opened fake PR #${pr}. No action was executed.`);
      window.show();
    },
  });
  const action = {
    id: 'a'.repeat(64), appId: 'fixture', repo: 'demo/fixture', ticket: 7, pr: 12,
    kind: 'approve-impact', request: 'Review and acknowledge the impact in Factory.',
  };
  void display('Factory action alert fixture', 'Switch to another app now. In five seconds the fixture will request one alert for demo ticket #7 and PR #12.');
  const timer = setTimeout(() => {
    alerts.publish(action);
    alerts.publish(action);
  }, 5000);
  window.on('closed', () => clearTimeout(timer));
});
app.on('window-all-closed', () => app.quit());
