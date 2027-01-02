const { contextBridge, ipcRenderer } = require('electron');

// Feature channels the windows may use beyond the named calls below.
const OPEN_PREFIXES = ['tickets:', 'feedback:', 'engines:', 'fixer:', 'setup:', 'errors:', 'tab'];
const allowed = (channel) => OPEN_PREFIXES.some((p) => channel.startsWith(p));

const invoke = (channel) => (...args) => ipcRenderer.invoke(channel, ...args);
const listen = (channel) => (cb) => {
  const handler = (_e, payload) => cb(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
};

contextBridge.exposeInMainWorld('factory', {
  state: invoke('state'),
  rendered: () => ipcRenderer.send('factory:rendered'),
  logs: invoke('logs'),
  addApp: invoke('app:add'),
  updateApp: invoke('app:update'),
  removeApp: invoke('app:remove'),
  selectApp: invoke('app:select'),
  startApp: invoke('app:start'),
  stopApp: invoke('app:stop'),
  restartApp: invoke('app:restart'),
  checkApp: invoke('app:check'),
  revealApp: invoke('app:reveal'),
  setSetting: invoke('settings:set'),
  openUrl: invoke('open:url'),
  quit: invoke('app:quit'),
  invoke: (channel, ...args) =>
    allowed(channel) ? ipcRenderer.invoke(channel, ...args) : Promise.reject(new Error('Blocked channel')),
  onState: listen('state'),
  onLog: listen('log'),
  on: (channel, cb) => (allowed(channel) ? listen(channel)(cb) : () => {}),
});
