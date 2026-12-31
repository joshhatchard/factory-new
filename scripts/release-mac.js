const fs = require('node:fs/promises');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const pkg = require('../package.json');
const { product, UPDATE_DISTRIBUTION, INTERNAL_CHANNEL, releaseTag, releaseAsset } = require('../src/product');
const { command, developerIdRequirement, verifyReleaseBundle, verifyReleaseMetadata, assessRelease, unpackRelease } = require('../src/update/mac');

const PROJECT = path.join(__dirname, '..');

async function packageBundle({ output, version, channel, identity, signed, distribution }) {
  const { build, Platform, Arch } = require('electron-builder');
  const electronDist = path.join(path.dirname(require.resolve('electron/package.json')), 'dist');
  await build({
    projectDir: PROJECT,
    targets: Platform.MAC.createTarget('dir', Arch.arm64),
    publish: 'never',
    config: {
      electronDist,
      extraResources: [
        { from: path.join(electronDist, 'LICENSE'), to: 'LICENSE.electron.txt' },
        { from: path.join(electronDist, 'LICENSES.chromium.html'), to: 'LICENSES.chromium.html' },
        { from: 'LICENSE', to: 'LICENSE.factory.txt' },
      ],
      directories: { output },
      buildVersion: version,
      extraMetadata: { version, factoryUpdateChannel: channel },
      forceCodeSigning: signed,
      mac: {
        identity,
        hardenedRuntime: signed,
        notarize: false, // The release command requires an explicit notarization result below.
        extendInfo: {
          FactoryReleaseTag: releaseTag(version, channel),
          FactoryReleaseRepository: distribution.repo,
        },
      },
    },
  });
  return path.join(output, 'mac-arm64', 'Factory.app');
}

function buildUI() {
  const result = spawnSync('npm', ['run', 'ui:build'], { cwd: PROJECT, stdio: 'inherit' });
  if (result.error || result.status !== 0) throw new Error('Factory UI build failed.');
}

async function zip(bundle, archive, run) {
  await run('/usr/bin/ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', bundle, archive], {
    timeout: 120000, message: 'Could not archive Factory.app.',
  });
}

async function notarize(bundle, work, profile, run) {
  const submission = path.join(work, 'notary-submission.zip');
  await zip(bundle, submission, run);
  const response = await run('/usr/bin/xcrun', [
    'notarytool', 'submit', submission, '--wait', '--output-format', 'json', '--keychain-profile', profile,
  ], { timeout: 30 * 60 * 1000, message: 'Apple notarization failed. Check the notarization profile and submission log.' });
  if (JSON.parse(response).status !== 'Accepted') throw new Error('Apple did not accept the Factory notarization submission.');
  await run('/usr/bin/xcrun', ['stapler', 'staple', bundle], { message: 'Could not staple the Factory notarization ticket.' });
}

async function prepareRelease(kind, {
  env = process.env, platform = process.platform, arch = process.arch, buildProduct = product,
  distribution = UPDATE_DISTRIBUTION, version = pkg.version, outputRoot = path.join(PROJECT, 'dist'),
  run = command, buildBundle = packageBundle, prepareUI = buildUI,
  verify = verifyReleaseBundle, verifyMetadata = verifyReleaseMetadata,
} = {}) {
  if (kind !== 'internal' && kind !== 'signed') throw new Error('Use npm run mac:release -- internal or signed.');
  const signed = kind === 'signed';
  const channel = signed ? distribution.channel : INTERNAL_CHANNEL;
  const buildDistribution = signed ? distribution : { ...distribution, appId: buildProduct.appId, repo: buildProduct.selfRepo };
  const identity = signed ? env.FACTORY_DEVELOPER_ID : '-';
  const profile = env.FACTORY_NOTARY_PROFILE;
  releaseTag(version, channel);
  if (signed) {
    if (!buildProduct.supportsSelfUpdate) throw new Error('Only the official Factory product can prepare a signed release.');
    if (!/^[A-F0-9]{40}$/i.test(identity || '') || !profile?.trim()) {
      throw new Error('Signed releases require FACTORY_DEVELOPER_ID and FACTORY_NOTARY_PROFILE.');
    }
    developerIdRequirement(distribution);
  }
  if (platform !== 'darwin' || arch !== distribution.arch) throw new Error('Factory release packaging requires an Apple silicon Mac.');
  await prepareUI();
  await fs.mkdir(outputRoot, { recursive: true });
  const work = await fs.mkdtemp(path.join(outputRoot, '.factory-mac-'));
  const artifacts = path.join(work, 'artifacts');
  try {
    await fs.mkdir(artifacts);
    const versions = [version];
    if (!signed) {
      const [major, minor, patch] = version.split('.').map(Number);
      versions.push(`${major}.${minor}.${patch + 1}`);
    }
    for (const [index, buildVersion] of versions.entries()) {
      const output = path.join(work, `build-${index}`);
      const bundle = await buildBundle({
        output, version: buildVersion, channel, identity: identity.toUpperCase(), signed, distribution: buildDistribution,
      });
      if (signed) {
        await verify(bundle, buildVersion, { distribution, run });
        await notarize(bundle, work, profile, run);
      }
      const name = releaseAsset(buildVersion, channel);
      const label = index ? 'UPDATE-FIXTURE-UNSIGNED-' : 'DOWNLOAD-UNSIGNED-';
      const archive = path.join(artifacts, signed ? name : label + name);
      await zip(bundle, archive, run);
      const unpacked = await unpackRelease(archive, path.join(work, `unpacked-${index}`), run);
      if (signed) {
        await verify(unpacked, buildVersion, { distribution, run });
        await run('/usr/bin/xcrun', ['stapler', 'validate', unpacked], {
          message: 'The packaged download is missing a valid notarization ticket.',
        });
        await assessRelease(unpacked, run);
      } else {
        await verifyMetadata(unpacked, buildVersion, releaseTag(buildVersion, channel), buildDistribution, run);
      }
    }
    // A complete result becomes visible under its final name only after verification.
    const ready = path.join(outputRoot, `macos-${kind}-${path.basename(work).slice('.factory-mac-'.length)}`);
    await fs.rename(artifacts, ready);
    return ready;
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
}

if (require.main === module) {
  prepareRelease(process.argv[2]).then(
    (output) => console.log(`Factory artifacts are in ${output}`),
    (err) => { console.error(err.message); process.exitCode = 1; },
  );
}

module.exports = { prepareRelease };
