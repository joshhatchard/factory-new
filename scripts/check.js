// Syntax-checks every .js file under src/, scripts/ and test/. The built UI in
// src/ui-dist is left to tsc and vite.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'ui-dist') walk(p, out);
    }
    else if (entry.name.endsWith('.js')) out.push(p);
  }
  return out;
}

const root = path.join(__dirname, '..');
const files = ['src', 'scripts', 'test'].flatMap((d) => walk(path.join(root, d)));
for (const f of files) execFileSync(process.execPath, ['--check', f], { stdio: 'inherit' });
console.log(`Syntax OK: ${files.length} files`);
