const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { createHash } = require('node:crypto');
const { UPDATE_DISTRIBUTION } = require('../product');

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
  } catch {
    throw new Error(message || 'A macOS update command failed.');
  }
}

async function certificate(bundle, scratch) {
  const stat = await fs.lstat(bundle);
  if (!stat.isDirectory() || await fs.realpath(bundle) !== bundle) throw new Error('Factory bundle must be a real directory.');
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

module.exports = { DESTINATION, EXECUTABLE, STAMP, SHA, TOOL_PATH, SYSTEM_ENV, command, certificate, verifyPair, sign, signingIdentity };
