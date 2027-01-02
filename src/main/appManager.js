// Owns the app runners and the "keep up to date with main" loop.
const { EventEmitter } = require('node:events');
const { AppRunner } = require('./runner');
const git = require('./git');
const { run } = require('./shell');
const { product } = require('../product');
const { report } = require('./errors');

class AppManager extends EventEmitter {
  constructor({
    getConfig,
    canCheck = () => true,
    makeRunner = (app) => new AppRunner(app),
    checkForUpdate = git.checkForUpdate,
    runInstall = (app, onLine) => run('npm install --no-audit --no-fund', { cwd: app.path, onLine }),
  }) {
    super();
    this.getConfig = getConfig;
    this.canCheck = canCheck;
    this.makeRunner = makeRunner;
    this.checkForUpdate = checkForUpdate;
    this.runInstall = runInstall;
    this.runners = new Map();
    this.checks = {}; // appId -> {at, status, reason}
    this.busy = new Set();
    this.timer = null;
  }

  app(id) {
    return this.getConfig().apps.find((a) => a.id === id);
  }

  runner(id) {
    const app = this.app(id);
    if (!app || app.isFactory || product.isSelfRepo(app.repo)) return null;
    let r = this.runners.get(id);
    if (!r) {
      r = this.makeRunner(app);
      r.on('log', (entry) => this.emit('log', id, entry));
      r.on('status', () => this.emit('change'));
      this.runners.set(id, r);
    }
    r.app = app; // pick up edits to the run command
    return r;
  }

  status(id) {
    return this.runners.get(id)?.status || 'stopped';
  }

  start(id) { this.runner(id)?.start(); }
  stop(id) { return this.runner(id)?.stop(); }
  restart(id) { return this.runner(id)?.restart(); }

  async remove(id) {
    await this.stop(id);
    this.runners.delete(id);
    delete this.checks[id];
  }

  async stopAll() {
    await Promise.all([...this.runners.values()].map((r) => r.stop({ graceMs: 3000 })));
  }

  // Check one app against GitHub; pull, install and restart when main moved.
  async check(id) {
    if (!this.canCheck() || this.busy.has(id)) return null;
    const r = this.runner(id);
    if (!r) return null;
    const app = r.app;
    this.busy.add(id);
    try {
      const prevLogged = this.checks[id]?.lastLogged;
      const result = await this.checkForUpdate(app.path, app.branch);
      const reason = result.status === 'error'
        ? report(Object.assign(new Error(result.reason), { cause: result.error }), { what: `Updating ${app.name} from ${app.branch}`, retries: true, tried: 'Factory left the folder as it was' }).message
        : result.reason || null;
      this.checks[id] = { at: Date.now(), status: result.status, reason };
      if (result.status === 'updated') {
        const n = result.changed?.length ?? 0;
        r.log(`Pulled new commits from ${app.branch} (${n} file${n === 1 ? '' : 's'} changed)`, 'factory');
        if (result.needsInstall) {
          r.log('Dependencies changed, running npm install', 'factory');
          const res = await this.runInstall(app, (l) => r.log(l, 'install'));
          if (res.code !== 0) {
            const { message } = report(Object.assign(new Error('Dependencies changed, but npm could not install them'), { code: res.code, stderr: res.stderr || res.stdout }), {
              what: `npm install for ${app.name}`, tried: 'Factory pulled the new commits and left the app on its old process', action: 'Open the app log for the npm output, fix it, then restart the app.' });
            r.log(message, 'factory');
            this.checks[id] = { at: Date.now(), status: 'error', reason: message };
            return result;
          }
        }
        if (r.status === 'running') {
          r.log('Restarting on the new code', 'factory');
          await r.restart();
        }
        this.emit('updated', id, result);
      } else if (result.status === 'error' || result.status === 'skipped') {
        if (prevLogged !== result.reason) r.log(`Auto-update: ${result.reason}`, 'factory');
        this.checks[id].lastLogged = result.reason;
      }
      return result;
    } finally {
      this.busy.delete(id);
      this.emit('change');
    }
  }

  async checkAll() {
    for (const app of this.getConfig().apps) {
      if (app.autoPull) await this.check(app.id);
    }
  }

  startWatching() {
    this.stopWatching();
    const loop = async () => {
      await this.checkAll().catch((err) => report(err, { what: 'Checking apps for updates', retries: true }));
      const secs = this.getConfig().settings.pollSeconds;
      this.timer = setTimeout(loop, secs * 1000);
    };
    this.timer = setTimeout(loop, 2000);
  }

  stopWatching() {
    clearTimeout(this.timer);
    this.timer = null;
  }
}

module.exports = { AppManager };
