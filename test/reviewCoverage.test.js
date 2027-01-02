const test = require('node:test');
const assert = require('node:assert/strict');
const { partitionDiff, coversDiff } = require('../src/main/reviewCoverage');

function addedFile(name, lines) {
  return `diff --git a/${name} b/${name}\nnew file mode 100644\n--- /dev/null\n+++ b/${name}\n@@ -0,0 +1,${lines.length} @@\n${lines.map((line) => '+' + line + '\n').join('')}`;
}

test('deterministically covers a diff larger than 55k by whole files when possible', () => {
  const first = addedFile('first.txt', ['a'.repeat(31000)]);
  const second = addedFile('second.txt', ['b'.repeat(30000) + '  ']);
  const diff = first + second;
  const plan = partitionDiff(diff);
  assert.deepEqual(plan, partitionDiff(diff));
  assert.equal(plan.reason, null);
  assert.deepEqual(plan.slices.map(({ start, end }) => diff.slice(start, end)), [first, second]);
  assert.equal(coversDiff(diff, plan.slices), true);
  assert.equal(coversDiff(diff, plan.slices.slice(1)), false);
  assert.equal(coversDiff(diff, [plan.slices[0], plan.slices[0], plan.slices[1]]), false);
  assert.equal(coversDiff(diff.replace('first.txt', 'third.txt'), plan.slices), false);
});

test('covers an oversized single file and line with bounded fragments and hunk context', () => {
  const diff = addedFile('long.txt', ['first', '🌱'.repeat(35000), 'last  ']);
  const plan = partitionDiff(diff);
  assert.equal(plan.reason, null);
  assert.equal(coversDiff(diff, plan.slices), true);
  assert.ok(plan.slices.length > 1);
  for (const slice of plan.slices) {
    assert.ok(slice.end - slice.start + slice.context.length <= 50000);
    assert.doesNotMatch(diff.slice(slice.start, slice.end), /[\uD800-\uDBFF]$/);
    if (slice.start) assert.match(slice.context, /long\.txt[\s\S]*@@ -0,0 \+1,3 @@/);
  }
});

test('prefers whole hunks and identifies truncated, binary and submodule patches', () => {
  const header = 'diff --git a/code b/code\n--- a/code\n+++ b/code\n';
  const first = '@@ -1 +1 @@ initialize\n-old\n+' + 'a'.repeat(28000) + '\n';
  const second = '@@ -8 +8 @@ finish\n-old\n+' + 'b'.repeat(28000) + '\n';
  const diff = header + first + second;
  const plan = partitionDiff(diff);
  assert.equal(plan.slices[0].end, header.length + first.length);
  assert.match(plan.slices[1].context, /a\/code/);
  assert.match(partitionDiff(header + first.replace('-old\n', '')).reason, /hunk line counts.*code/i);
  assert.match(partitionDiff('diff --git a/photo b/photo\nBinary files a/photo and b/photo differ\n').reason, /binary.*photo/i);
  assert.match(partitionDiff('diff --git a/vendor b/vendor\nindex abc..def 160000\n').reason, /submodule.*vendor/i);
});
