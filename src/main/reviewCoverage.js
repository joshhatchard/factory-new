const { createHash } = require('node:crypto');

const SLICE_CHARS = 50_000;
const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: .*)?$/;
const FILE_METADATA = /^(?:index |old mode |new mode |new file mode |deleted file mode |similarity index |dissimilarity index |rename (?:from|to) |copy (?:from|to) |--- |\+\+\+ )/;
const digest = (text) => createHash('sha256').update(text).digest('hex');

function partitionDiff(diff) {
  const files = [...diff.matchAll(/^diff --git .+$/gm)];
  const slices = [];
  let highRisk = false;
  const unavailable = (reason) => ({ slices: [], highRisk, reason });
  if (!diff) return { slices, highRisk, reason: null };
  if (files[0]?.index !== 0 || !diff.endsWith('\n')) return unavailable('The Git patch is missing its first file header or final newline.');

  function append(start, end, context = '') {
    const previous = slices.at(-1);
    if (!context && previous && end - previous.start + previous.context.length <= SLICE_CHARS) {
      previous.end = end;
    } else {
      slices.push({ start, end, context });
    }
  }

  for (const [index, file] of files.entries()) {
    const start = file.index;
    const end = files[index + 1]?.index ?? diff.length;
    const patch = diff.slice(start, end);
    const name = file[0].slice('diff --git '.length, 240);
    const hunks = [];
    let offset = start + file[0].length + 1;
    let active;
    const validCounts = () => !active || (active.oldLines === active.oldCount && active.newLines === active.newCount);
    if (/[\0\uFFFD]/.test(patch)) return unavailable(`The patch for ${name} contains NUL or ambiguous UTF-8 replacement bytes.`);
    for (const line of patch.slice(file[0].length + 1, -1).split('\n')) {
      const header = HUNK.exec(line);
      if (header) {
        if (!validCounts()) return unavailable(`The patch hunk line counts do not match for ${name}.`);
        active = {
          start: offset, header: line, oldCount: Number(header[2] ?? 1), newCount: Number(header[4] ?? 1),
          oldLines: 0, newLines: 0,
        };
        hunks.push(active);
      } else if (active) {
        if (line.startsWith(' ') || line.startsWith('-')) active.oldLines++;
        if (line.startsWith(' ') || line.startsWith('+')) active.newLines++;
        if (!/^[ +\-]/.test(line) && line !== '\\ No newline at end of file') {
          return unavailable(`Unexpected content in a patch hunk for ${name}.`);
        }
      } else {
        if (/^(?:Binary files .* differ|GIT binary patch)$/.test(line)) {
          highRisk = true;
          return unavailable(`The binary change for ${name} is unavailable as text.`);
        }
        if (/^(?:index .* |(?:old|new|new file|deleted file) mode )160000$/.test(line)) {
          highRisk = true;
          return unavailable(`The submodule change for ${name} requires inspection of the referenced repository.`);
        }
        if (/^(?:old|new) mode \d+$/.test(line)) highRisk = true;
        if (!FILE_METADATA.test(line)) return unavailable(`Unexpected file metadata in the patch for ${name}.`);
      }
      offset += line.length + 1;
    }
    if (!validCounts()) return unavailable(`The patch hunk line counts do not match for ${name}.`);

    if (end - start <= SLICE_CHARS) {
      append(start, end);
      continue;
    }

    const metadataEnd = hunks[0]?.start ?? end;
    const metadata = diff.slice(start, metadataEnd);
    if (metadata.length >= SLICE_CHARS || !hunks.length) return unavailable(`The file metadata alone exceeds a review slice for ${name}.`);
    for (const [hunkIndex, hunk] of hunks.entries()) {
      const hunkEnd = hunks[hunkIndex + 1]?.start ?? end;
      if (hunkIndex === 0 && hunkEnd - start <= SLICE_CHARS) {
        append(start, hunkEnd);
        continue;
      }
      const prior = slices.at(-1);
      if (prior && hunkEnd - prior.start + prior.context.length <= SLICE_CHARS) {
        prior.end = hunkEnd;
        continue;
      }
      let position = hunkIndex === 0 ? start : hunk.start;
      while (position < hunkEnd) {
        const context = position === start ? ''
          : position === hunk.start ? metadata : `${metadata}${hunk.header}\n`;
        const room = SLICE_CHARS - context.length;
        if (room < 2) return unavailable(`The hunk header and file metadata exceed a review slice for ${name}.`);
        let stop = Math.min(hunkEnd, position + room);
        if (stop < hunkEnd) {
          const lineEnd = diff.lastIndexOf('\n', stop - 1) + 1;
          if (lineEnd > position) stop = lineEnd;
          else if (/[\uD800-\uDBFF]/.test(diff[stop - 1])) stop--;
        }
        append(position, stop, context);
        position = stop;
      }
    }
  }
  for (const slice of slices) slice.digest = digest(diff.slice(slice.start, slice.end));
  return { slices, highRisk, reason: null };
}

function coversDiff(diff, slices) {
  let offset = 0;
  for (const { start, end, digest: expected } of slices) {
    if (start !== offset || !Number.isSafeInteger(end) || end <= start || end > diff.length
        || expected !== digest(diff.slice(start, end))) return false;
    offset = end;
  }
  return offset === diff.length;
}

module.exports = { partitionDiff, coversDiff, digest };
