// Screen capture: the built-in macOS drag-to-select tool.
const fs = require('node:fs');
const path = require('node:path');
const { runFile } = require('./shell');

// Resolves the screenshot path, or null if the user pressed Esc.
async function captureRegion(dir, exec = runFile, platform = process.platform) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `capture-${Date.now()}.png`);
  if (platform === 'darwin') {
    // -i interactive (drag a region, or Space then click a window), -x no sound
    await exec('screencapture', ['-i', '-x', file]);
  } else {
    // Development fallback (Linux): whole screen via ImageMagick.
    await exec('import', ['-window', 'root', file]);
  }
  return fs.existsSync(file) && fs.statSync(file).size > 0 ? file : null;
}

module.exports = { captureRegion };
