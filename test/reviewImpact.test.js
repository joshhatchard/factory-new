const test = require('node:test');
const assert = require('node:assert/strict');
const { reviewImpact } = require('../src/main/reviewImpact');

const patch = (file, change) => `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -1 +1 @@\n-old\n+${change}\n`;

test('approval is driven by a change in impact rather than broad filenames', () => {
  assert.deepEqual(reviewImpact(patch('src/billing.js', 'const heading = "Billing history";')), { categories: [], ambiguous: false });
  assert.deepEqual(reviewImpact(patch('src/worker.js', 'await stripe.transfers.create(params);')).categories, ['money movement']);
  assert.deepEqual(reviewImpact(patch('db/migrate.sql', 'DROP TABLE customers;')).categories, ['data loss']);
  assert.deepEqual(reviewImpact(patch('.github/workflows/release.yml', '  environment: production')).categories, ['deployment controls']);
  assert.deepEqual(reviewImpact(patch('policy.yml', '  permissions: write-all')).categories, ['access or permissions']);
  assert.deepEqual(reviewImpact(patch('settings.txt', '-----BEGIN PRIVATE KEY-----')).categories, ['secret exposure']);
  assert.equal(reviewImpact(patch('src/main.js', 'await authorize(request);')).ambiguous, false);
  assert.equal(reviewImpact(patch('src/main.js', 'if (process.env.DISABLE_AUTH) return next();')).ambiguous, true);
});
