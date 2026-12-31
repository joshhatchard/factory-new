const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { prepareRelease } = require('../scripts/release-mac');
const { UPDATE_DISTRIBUTION, readProduct, releaseAsset } = require('../src/product');

async function fixture(t, failure) {
  const outputRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'factory-release-test-'));
  t.after(() => fs.rm(outputRoot, { recursive: true, force: true }));
  const steps = [];
  const options = {
    platform: 'darwin', arch: 'arm64', outputRoot, version: '1.2.3',
    distribution: { ...UPDATE_DISTRIBUTION, teamId: 'EXAMPLE123' },
    env: { FACTORY_DEVELOPER_ID: 'A'.repeat(40), FACTORY_NOTARY_PROFILE: 'fixture' },
    prepareUI: async () => { steps.push('ui'); },
    buildBundle: async ({ signed, identity, channel, output }) => {
      steps.push('build');
      assert.equal(identity, signed ? 'A'.repeat(40) : '-');
      assert.equal(channel, signed ? 'mac-stable-v1' : 'mac-internal-v1');
      if (failure === 'signing') throw new Error('signing failed');
      return path.join(output, 'Factory.app');
    },
    verify: async (bundle) => {
      steps.push(bundle.includes('unpacked') ? 'verify download' : 'verify signed app');
      if (failure === 'signature') throw new Error('invalid signature');
    },
    verifyMetadata: async (_bundle, version, tag) => {
      steps.push(tag);
      assert.ok(tag.endsWith(version));
    },
    run: async (file, args) => {
      if (file.endsWith('/ditto')) {
        steps.push('zip');
        await fs.writeFile(args.at(-1), '');
      } else if (file.endsWith('/tar')) {
        steps.push('unpack');
      } else if (args[0] === 'notarytool') {
        steps.push('notarize');
        if (failure === 'notary unavailable') throw new Error('notary unavailable');
        return JSON.stringify({ status: failure === 'notary rejection' ? 'Invalid' : 'Accepted' });
      } else {
        const step = args[0] === 'stapler' ? args[1] : 'gatekeeper';
        steps.push(step);
        if (failure === step) throw new Error(`${step} failed`);
      }
    },
  };
  return { options, steps };
}

test('signed preparation requires credentials, a reviewed publisher pin, and the official product', async (t) => {
  const { options, steps } = await fixture(t);
  for (const env of [{}, { FACTORY_DEVELOPER_ID: 'A'.repeat(40) }, { FACTORY_NOTARY_PROFILE: 'fixture' }]) {
    await assert.rejects(prepareRelease('signed', { ...options, env }), /require FACTORY_DEVELOPER_ID/);
  }
  await assert.rejects(prepareRelease('signed', { ...options, distribution: UPDATE_DISTRIBUTION }), /Team ID/);
  await assert.rejects(prepareRelease('signed', { ...options, buildProduct: { supportsSelfUpdate: false } }), /official Factory product/);
  assert.deepEqual(steps, []);
  assert.deepEqual(await fs.readdir(options.outputRoot), []);
});

for (const failure of ['signing', 'signature', 'notary unavailable', 'notary rejection', 'staple', 'validate', 'gatekeeper']) {
  test(`signed preparation leaves no release output after ${failure} fails`, async (t) => {
    const { options } = await fixture(t, failure);
    await assert.rejects(prepareRelease('signed', options));
    assert.deepEqual(await fs.readdir(options.outputRoot), []);
  });
}

test('only a verified, notarized and stapled download becomes a signed artifact', async (t) => {
  const { options, steps } = await fixture(t);
  const ready = await prepareRelease('signed', options);
  assert.deepEqual(await fs.readdir(ready), [releaseAsset('1.2.3')]);
  assert.deepEqual(steps, [
    'ui', 'build', 'verify signed app', 'zip', 'notarize', 'staple', 'zip', 'unpack', 'verify download', 'validate', 'gatekeeper',
  ]);
});

test('the internal download and newer update fixture have unsigned labels and their own channel', async (t) => {
  const { options, steps } = await fixture(t);
  const fork = readProduct({ appId: 'org.example.factory', selfRepo: 'example/factory' });
  const ready = await prepareRelease('internal', {
    ...options, env: {}, buildProduct: fork,
    async verifyMetadata(bundle, version, tag, distribution) {
      assert.equal(distribution.appId, fork.appId);
      assert.equal(distribution.repo, fork.selfRepo);
      await options.verifyMetadata(bundle, version, tag);
    },
  });
  assert.deepEqual((await fs.readdir(ready)).sort(), [
    'DOWNLOAD-UNSIGNED-Factory-mac-internal-v1-1.2.3-arm64.zip',
    'UPDATE-FIXTURE-UNSIGNED-Factory-mac-internal-v1-1.2.4-arm64.zip',
  ]);
  assert.deepEqual(steps, ['ui', 'build', 'zip', 'unpack', 'mac-internal-v1-1.2.3', 'build', 'zip', 'unpack', 'mac-internal-v1-1.2.4']);
});
