// Runs one registered app's command and keeps its recent log lines.
const { EventEmitter } = require('node:events');
const { spawnLong } = require('./shell');

const MAX_LOG_LINES = 1000;

class AppRunner extends EventEmitter {
  constructor(app, { spawn = spawnLong } = {}) {
    super();
    this.app = app;
    this.spawn = spawn;
    this.child = null;
    this.status = 'stopped'; // stopped | running | crashed
    this.logs = [];
    this.stopping = false;
  }

  log(line, kind = 'app') {
    const entry = { t: Date.now(), kind, line: String(line) };
    this.logs.push(entry);
    if (this.logs.length > MAX_LOG_LINES) this.logs.splice(0, this.logs.length - MAX_LOG_LINES);
    this.emit('log', entry);
  }

  setStatus(status) {
    this.status = status;
    this.emit('status', status);
  }

  start() {
    if (this.child) return;
    this.log(`$ ${this.app.runCommand}`, 'factory');
    this.stopping = false;
    const child = this.spawn(this.app.runCommand, {
      cwd: this.app.path,
      onLine: (l) => this.log(l),
    });
    this.child = child;
    this.setStatus('running');
    child.on('exit', (code, signal) => {
      if (this.child !== child) return;
      this.child = null;
      if (this.stopping) {
        this.log('Stopped', 'factory');
        this.setStatus('stopped');
      } else {
        this.log(`Exited (${signal || code})`, 'factory');
        this.setStatus(code === 0 ? 'stopped' : 'crashed');
      }
    });
    child.on('error', (err) => this.log(`Could not start: ${err.message}`, 'factory'));
  }

  stop({ graceMs = 5000 } = {}) {
    const child = this.child;
    if (!child) return Promise.resolve();
    this.stopping = true;
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        resolve();
      };
      child.once('exit', done);
      killGroup(child, 'SIGTERM');
      const timer = setTimeout(() => killGroup(child, 'SIGKILL'), graceMs);
    });
  }

  async restart() {
    await this.stop();
    this.start();
  }
}

function killGroup(child, signal) {
  try {
    process.kill(-child.pid, signal);
  } catch {
    try { child.kill(signal); } catch {}
  }
}

module.exports = { AppRunner, MAX_LOG_LINES };
