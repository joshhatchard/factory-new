const test = require('node:test');
const assert = require('node:assert');
test('package.json is valid', () => {
  const pkg = require('../package.json');
  assert.equal(pkg.main, 'src/main/main.js');
});
