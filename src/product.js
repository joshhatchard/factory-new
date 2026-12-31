const UPDATE_DISTRIBUTION = Object.freeze({
  appId: 'com.joshhatchard.factory',
  repo: 'joshhatchard/factory-new',
  channel: 'mac-stable-v1',
  arch: 'arm64',
  // Set in a reviewed change after the owner confirms the Developer ID team.
  teamId: null,
});

const INTERNAL_CHANNEL = 'mac-internal-v1';
const VERSION = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;

function releaseTag(version, channel = UPDATE_DISTRIBUTION.channel) {
  if (typeof version !== 'string' || !VERSION.test(version)) throw new Error('Expected a three-part macOS release version.');
  return `${channel}-${version}`;
}

function releaseAsset(version, channel = UPDATE_DISTRIBUTION.channel) {
  return `Factory-${releaseTag(version, channel)}-${UPDATE_DISTRIBUTION.arch}.zip`;
}

function newerVersion(candidate, installed) {
  if (typeof candidate !== 'string' || typeof installed !== 'string' || !VERSION.test(candidate) || !VERSION.test(installed)) return false;
  const current = installed.split('.').map(Number);
  const next = candidate.split('.').map(Number);
  const index = next.findIndex((part, i) => part !== current[i]);
  return index !== -1 && next[index] > current[index];
}

function updateMode(build, releaseChannel) {
  if (!build.supportsSelfUpdate) return null;
  if (releaseChannel === undefined) return 'local';
  if (releaseChannel === UPDATE_DISTRIBUTION.channel) return 'release';
  return null;
}

function readProduct(metadata) {
  const { appId, selfRepo } = metadata || {};
  if (typeof appId !== 'string' || appId === 'your.id' || !/^[a-z0-9][a-z0-9-]*(?:\.[a-z0-9][a-z0-9-]*)+$/i.test(appId)) {
    throw new Error('package.json factoryProduct.appId must be a reverse-DNS application ID.');
  }
  if (typeof selfRepo !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*\/(?!\.{1,2}$)[a-z0-9_.-]+$/i.test(selfRepo)
      || /\.git$/i.test(selfRepo)) {
    throw new Error('package.json factoryProduct.selfRepo must be a GitHub owner/repo slug.');
  }
  const repo = selfRepo.toLowerCase();
  return Object.freeze({
    appId,
    selfRepo: repo,
    isSelfRepo: (slug) => typeof slug === 'string' && slug.toLowerCase() === repo,
    supportsSelfUpdate: appId === UPDATE_DISTRIBUTION.appId && repo === UPDATE_DISTRIBUTION.repo,
  });
}

const { factoryProduct, factoryUpdateChannel } = require('../package.json');
const product = readProduct(factoryProduct);
const mode = updateMode(product, factoryUpdateChannel);

module.exports = {
  product, readProduct, mode, updateMode, UPDATE_DISTRIBUTION, INTERNAL_CHANNEL, VERSION,
  releaseTag, releaseAsset, newerVersion,
};
