// Writes main-process output and crashes to a log file:
// macOS: ~/Library/Logs/Factory/main.log
const fs = require('node:fs');
const path = require('node:path');
const util = require('node:util');

let file = null;

function write(level, args) {
  if (!file) return;
  const line = `${new Date().toISOString()} [${level}] ${util.format(...args)}\n`;
  try { fs.appendFileSync(file, line); } catch {}
}

function setup(app) {
  const dir = app.getPath('logs');
  fs.mkdirSync(dir, { recursive: true });
  file = path.join(dir, 'main.log');
  try {
    if (fs.existsSync(file) && fs.statSync(file).size > 2 * 1024 * 1024) fs.renameSync(file, `${file}.old`);
  } catch {}
  for (const level of ['log', 'warn', 'error']) {
    const orig = console[level].bind(console);
    console[level] = (...args) => { write(level, args); orig(...args); };
  }
  process.on('uncaughtException', (err) => write('crash', [err && err.stack ? err.stack : err]));
  process.on('unhandledRejection', (err) => write('crash', [err && err.stack ? err.stack : err]));
  write('log', [`Factory ${app.getVersion()} starting (packaged: ${app.isPackaged}, electron ${process.versions.electron})`]);
  return file;
}

module.exports = { setup, path: () => file };
