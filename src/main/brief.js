// A short "project brief" per app: a map of the codebase that engines get up
// front, so they don't spend their first minutes finding their way around.
const fs = require('node:fs');
const path = require('node:path');

const REFRESH_MS = 60 * 60 * 1000; // at most once an hour

function briefPrompt(appName) {
  return [
    `Write a project brief for the app "${appName}" in this folder, for a coding agent that will fix tickets in it.`,
    'Read the code, but do not change any files. Reply with ONLY the brief in Markdown, at most 120 lines:',
    '## Stack: languages, frameworks, build tools.',
    '## Commands: install, run, test, lint, typecheck, format, e2e.',
    '## Map: the important folders and files, one line each on what lives there.',
    '## How things fit: main data flow, state management, where UI screens and components live.',
    '## Conventions: naming, styling approach, testing patterns, anything a newcomer would get wrong.',
    'Be concrete and use real paths. No filler.',
  ].join('\n');
}

class Briefs {
  constructor({ dataDir, runEngine }) {
    this.dir = path.join(dataDir, 'briefs');
    this.runEngine = runEngine;
    this.busy = new Map();
  }

  file(app) {
    return path.join(this.dir, `${app.repo.replace('/', '__')}.md`);
  }

  read(app) {
    try { return fs.readFileSync(this.file(app), 'utf8'); } catch { return null; }
  }

  age(app) {
    try { return Date.now() - fs.statSync(this.file(app)).mtimeMs; } catch { return Infinity; }
  }

  // Writes the brief with a read-only engine run. Returns the text or null.
  async generate(app, { engineId, customEngines, cwd, force = false } = {}) {
    if (!engineId) return this.read(app);
    if (!force && this.age(app) < REFRESH_MS) return this.read(app);
    const key = app.repo;
    if (this.busy.has(key)) return this.busy.get(key);
    const job = (async () => {
      const res = await this.runEngine({
        engineId, mode: 'draft', prompt: briefPrompt(app.name), cwd: cwd || app.path, customEngines,
        workDir: path.join(path.dirname(this.dir), 'runs'), timeoutMs: 8 * 60 * 1000,
      });
      const text = String(res.text || '').replace(/^```(?:markdown|md)?\n|\n```\s*$/g, '').trim();
      if (!res.ok || text.length < 80) return this.read(app);
      fs.mkdirSync(this.dir, { recursive: true });
      fs.writeFileSync(this.file(app), `${text}\n`);
      return text;
    })().finally(() => this.busy.delete(key));
    this.busy.set(key, job);
    return job;
  }
}

module.exports = { Briefs, briefPrompt, REFRESH_MS };
