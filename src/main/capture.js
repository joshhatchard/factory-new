// Screen capture: the built-in macOS drag-to-select tool.
const fs = require('node:fs');
const path = require('node:path');
const { runFile } = require('./shell');

// Resolves the screenshot path, or null if the user pressed Esc.
async function captureRegion(dir, exec = runFile, platform = process.platform) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `capture-${Date.now()}.png`);
  const mac = platform === 'darwin';
  // On macOS, -i lets the user select a region and -x suppresses the sound.
  const { code, stderr } = await (mac
    ? exec('screencapture', ['-i', '-x', file], { timeoutMs: 120000 })
    : exec('import', ['-window', 'root', file], { timeoutMs: 120000 }));
  // macOS exits with status 1 and no diagnostic when the user presses Esc.
  if (mac && code === 1 && !stderr?.trim()) return null;
  if (code !== 0) throw new Error(stderr?.trim() || `Screenshot capture exited with status ${code}.`);
  return fs.existsSync(file) && fs.statSync(file).size > 0 ? file : null;
}

// macOS Screen Recording permission for Factory:
// 'granted' | 'not-determined' | 'denied' | 'restricted' | 'unknown'.
function screenPermission(systemPreferences, platform = process.platform) {
  if (platform !== 'darwin' || !systemPreferences?.getMediaAccessStatus) return 'unknown';
  try {
    return systemPreferences.getMediaAccessStatus('screen');
  } catch {
    return 'unknown';
  }
}

// Only start a capture when it won't just trigger the macOS prompt again.
// 'not-determined' is the first time: macOS asks once, then remembers.
function canCapture(status) {
  return status === 'granted' || status === 'not-determined' || status === 'unknown';
}

const SCREEN_SETTINGS_URL = 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture';

module.exports = { captureRegion, screenPermission, canCapture, SCREEN_SETTINGS_URL };
