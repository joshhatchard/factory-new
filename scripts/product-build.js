const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { product } = require('../src/product');

// Seals the commit inside the signed app, so a bundle copied into Applications
// without its build stamp still knows which version it is. Only for a clean
// checkout (or the updater's own build of a named commit).
function buildCommit() {
  if (process.env.FACTORY_BUILD_COMMIT) return process.env.FACTORY_BUILD_COMMIT;
  const git = (...args) => execFileSync('git', args, { cwd: path.join(__dirname, '..'), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  try {
    return git('status', '--porcelain', '--untracked-files=no', '--', '.', ':!package-lock.json') ? null : git('rev-parse', 'HEAD');
  } catch { return null; }
}

const commit = buildCommit();
module.exports = { appId: product.appId, ...(commit && { extraMetadata: { factoryBuildCommit: commit } }) };
