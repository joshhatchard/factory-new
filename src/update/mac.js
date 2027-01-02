const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { createHash } = require('node:crypto');
const { UPDATE_DISTRIBUTION, releaseTag, newerVersion } = require('../product');

const exec = promisify(execFile);
const DESTINATION = '/Applications/Factory.app';
const EXECUTABLE = 'Contents/MacOS/Factory';
const STAMP = 'Contents/Resources/factory-build-commit';
const SHA = /^[0-9a-f]{40}$/;
const TOOL_PATH = '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin';
const SYSTEM_ENV = { PATH: TOOL_PATH, HOME: os.homedir() };

async function command(file, args, { message, ...options } = {}) {
  try {
    return (await exec(file, args, { env: SYSTEM_ENV, timeout: 30000, ...options })).stdout;
  } catch (err) {
    throw new Error(message || 'A macOS update command failed.', { cause: err });
  }
}

async function checkBundleDirectory(bundle) {
  const stat = await fs.lstat(bundle);
  if (!stat.isDirectory() || await fs.realpath(bundle) !== bundle) throw new Error('Factory bundle must be a real directory.');
}

async function certificate(bundle, scratch) {
  await checkBundleDirectory(bundle);
  await command('/usr/bin/codesign', ['--verify', '--deep', '--strict', '-R', `=identifier "${UPDATE_DISTRIBUTION.appId}"`, bundle], {
    message: 'Factory must have a valid certificate signature. Run the signed bootstrap first.',
  });
  const certs = await fs.mkdtemp(path.join(scratch, 'cert-'));
  try {
    await command('/usr/bin/codesign', ['-d', '--extract-certificates=codesign', bundle], { cwd: certs });
    return await fs.readFile(path.join(certs, 'codesign0')).catch(() => {
      throw new Error('Factory needs a certificate-backed signature. Run the signed bootstrap.');
    });
  } finally {
    await fs.rm(certs, { recursive: true, force: true });
  }
}

async function bundleVersion(bundle, run = command) {
  return (await run('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', path.join(bundle, 'Contents/Info.plist')])).trim();
}

async function verifyReleaseMetadata(bundle, version, tag, { appId, repo }, run = command) {
  const plist = path.join(bundle, 'Contents/Info.plist');
  for (const [key, value] of Object.entries({
    CFBundleIdentifier: appId,
    CFBundleExecutable: path.basename(EXECUTABLE),
    CFBundleShortVersionString: version,
    CFBundleVersion: version,
    FactoryReleaseTag: tag,
    FactoryReleaseRepository: repo,
  })) {
    const actual = await run('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', plist]);
    if (actual.trim() !== value) throw new Error(`Factory release bundle has an unexpected ${key}.`);
  }
  // Check for a thin ARM64 Mach-O without requiring Xcode tools on user Macs.
  const executable = await fs.open(path.join(bundle, EXECUTABLE), 'r');
  try {
    const header = Buffer.alloc(8);
    const { bytesRead } = await executable.read(header);
    if (bytesRead !== header.length || header.readUInt32LE(0) !== 0xfeedfacf || header.readUInt32LE(4) !== 0x0100000c) {
      throw new Error('Factory release bundle has the wrong architecture.');
    }
  } finally {
    await executable.close();
  }
}

function developerIdRequirement({ teamId, appId } = UPDATE_DISTRIBUTION) {
  if (!/^[A-Z0-9]{10}$/.test(teamId || '')) throw new Error('The official Developer ID Team ID has not been configured.');
  return `=anchor apple generic and identifier "${appId}" and certificate 1[field.1.2.840.113635.100.6.2.6] exists`
    + ` and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = "${teamId}"`;
}

async function verifyReleaseBundle(bundle, version, { distribution = UPDATE_DISTRIBUTION, run = command } = {}) {
  const tag = releaseTag(version, distribution.channel);
  const requirement = developerIdRequirement(distribution);
  await checkBundleDirectory(bundle);
  await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', '-R', requirement, bundle], {
    message: 'Factory release signature does not match the official Developer ID publisher and app ID.',
  });
  await verifyReleaseMetadata(bundle, version, tag, distribution, run);
}

async function assessRelease(bundle, run = command) {
  await run('/usr/sbin/spctl', ['--assess', '--ignore-cache', '--type', 'execute', bundle], {
    message: 'Gatekeeper did not accept the Factory release.',
  });
}

async function verifyReleasePair(installed, candidate, current, version, options) {
  if (!newerVersion(version, current)) throw new Error('Factory release must be newer than the installed version.');
  await verifyReleaseBundle(installed, current, options);
  await verifyReleaseBundle(candidate, version, options);
  await assessRelease(candidate, options?.run);
}

async function unpackRelease(archive, directory, run = command) {
  await fs.mkdir(directory);
  // bsdtar's default extraction checks reject parent and symlink traversal.
  await run('/usr/bin/tar', ['-xf', archive, '-C', directory], {
    timeout: 120000, message: 'Could not unpack the Factory download.',
  });
  return path.join(directory, 'Factory.app');
}

// The stamp beside the app names its commit. A bundle copied in by hand can
// lack it; the build also seals the commit inside the signed app, and `sealed`
// is that value for the running app. Nothing is written into the signed bundle.
async function installedRevision(bundle, sealed = require('../../package.json').factoryBuildCommit) {
  const stamp = path.join(bundle, STAMP);
  let revision;
  try { revision = (await fs.readFile(stamp, 'utf8')).trim(); }
  catch (err) {
    if (err.code !== 'ENOENT') throw err;
    if (SHA.test(sealed || '')) return sealed;
    // A build copied in by hand has no stamp: that is an unknown revision, not a file access problem.
    throw Object.assign(new Error('Installed revision is unknown. Run the signed bootstrap.', { cause: err }), {
      reason: 'missing-stamp',
      explain: {
        cause: `the installed app has no build stamp (${stamp}), so Factory cannot tell which version it is. It was probably copied into Applications by hand.`,
        action: 'Run the signed bootstrap: quit Factory, then run `npm run install-app -- --self-update-bootstrap` in a clean checkout of main. Factory will not edit the signed app.',
      },
    });
  }
  if (!SHA.test(revision)) {
    throw Object.assign(new Error('Installed revision is unknown. Run the signed bootstrap.'), {
      reason: 'unknown-revision',
      explain: {
        cause: `the build stamp in the installed app is not a commit (${stamp}).`,
        action: 'Run the signed bootstrap: quit Factory, then run `npm run install-app -- --self-update-bootstrap` in a clean checkout of main.',
      },
    });
  }
  return revision;
}

async function verifyPair(installed, candidate, revision, scratch, expectedCertificate) {
  const current = await certificate(installed, scratch);
  const staged = await certificate(candidate, scratch);
  if (!staged.equals(current) || (expectedCertificate && !current.equals(expectedCertificate))) {
    throw new Error('The staged signature does not match the installed Factory certificate.');
  }
  if (!SHA.test(revision) || (await fs.readFile(path.join(candidate, STAMP), 'utf8')).trim() !== revision) {
    throw new Error('The staged Factory revision does not match the verified revision.');
  }
}

async function sign(bundle, identity) {
  await command('/usr/bin/codesign', ['--force', '--deep', '--sign', identity, bundle], {
    message: 'Signing failed. Check that the installed certificate’s private key is available and codesign can use it.',
  });
}

function signingIdentity(cert) {
  // codesign accepts the certificate fingerprint as a keychain identity selector.
  return createHash('sha1').update(cert).digest('hex').toUpperCase();
}

module.exports = {
  DESTINATION, EXECUTABLE, STAMP, SHA, TOOL_PATH, SYSTEM_ENV, command, certificate, verifyPair, sign, signingIdentity,
  installedRevision, bundleVersion, verifyReleaseMetadata, developerIdRequirement, verifyReleaseBundle, assessRelease, verifyReleasePair, unpackRelease,
};
