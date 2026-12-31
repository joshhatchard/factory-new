// Only the official distribution can use the signed updater.
const UPDATE_DISTRIBUTION = Object.freeze({
  appId: 'com.joshhatchard.factory',
  repo: 'joshhatchard/factory-new',
});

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

const product = readProduct(require('../package.json').factoryProduct);

module.exports = { product, readProduct, UPDATE_DISTRIBUTION };
