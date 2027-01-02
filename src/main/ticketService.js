// Files, lists and updates factory tickets (GitHub Issues).
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const labels = require('./labels');
const tickets = require('./tickets');
const engines = require('./engines');
const { runEngine, installed } = require('./engineRunner');
const { report, redact } = require('./errors');
const { shared: sharedCodexModels, ROLE_SETTINGS } = require('./codexModels');
const { UsageLedger, spendGate, setProviderCooldown, quotaResetAt } = require('./efficiency');

const { ProviderUsage, readCodexQuota, PROVIDERS } = require('./providerUsage');

class TicketService extends EventEmitter {
  constructor({ getConfig, gh, dataDir, runEngineFn = runEngine, installedFn = installed, codexModels = sharedCodexModels }) {
    super();
    this.codexModels = codexModels;
    this.getConfig = getConfig;
    this.gh = gh;
    this.dataDir = dataDir;
    this.runEngine = runEngineFn;
    this.installedFn = installedFn;
    this.ledger = new UsageLedger(dataDir);
    this.providerUsage = new ProviderUsage({ dataDir, ledger: this.ledger, readCodex: runEngineFn === runEngine ? readCodexQuota : null, codexModels });
    this.issues = {}; // appId -> {items, error, at}
    this.writing = new Set();
    this.writeFailures = new Map(); // repo#number -> why the last write-up failed
    this.pending = []; // tickets being filed: {id, appId, title, step}
    this.intakes = new Map(); // repo + normalized owner words -> one in-flight filing
    this.refreshes = new Map(); // serialize refreshes for each repo
    this.labelsReady = new Set();
    this.installedCache = null;
  }

  screensDir() {
    const d = path.join(this.dataDir, 'screens');
    fs.mkdirSync(d, { recursive: true });
    return d;
  }

  app(id) {
    return this.getConfig().apps.find((a) => a.id === id);
  }

  async engineInstalled() {
    if (!this.installedCache) this.installedCache = await this.installedFn(this.getConfig().settings.customEngines);
    return this.installedCache;
  }

  // The engine to write tickets with: the app's engine if it can draft,
  // otherwise the first installed engine that can.
  async draftEngine(app) {
    const settings = this.getConfig().settings;
    const custom = settings.customEngines;
    const have = await this.engineInstalled();
    const explicit = app.engine || null;
    const preferred = [explicit || settings.defaultEngine].filter(Boolean);
    for (const id of preferred) {
      const e = engines.find(id, custom);
      if (e && e.canDraft && have[id] && this.providerUsage.gate(id, settings).ok) return id;
      // An app selection is explicit even when that CLI cannot draft. Never
      // silently send owner text to another provider.
      if (explicit) return null;
    }
    if (explicit) return null;
    if (!settings.allowAlternateEngine && !explicit) return null;
    for (const e of engines.list(custom)) if (e.canDraft && have[e.id] && this.providerUsage.gate(e.id, settings).ok && (!PROVIDERS.includes(preferred[0]) || PROVIDERS.includes(e.id))) return e.id;
    return null;
  }

  async ensureLabels(repo) {
    if (this.labelsReady.has(repo)) return;
    await this.gh.ensureLabels(repo, labels.DEFINITIONS);
    this.labelsReady.add(repo);
  }

  // Comment + screenshot -> issue. Files a raw issue first so nothing is lost,
  // then writes it up properly and moves it to draft or approved.
  async file(input) {
    const app = this.app(input.appId);
    const key = app?.repo && `${app.repo}\n${String(input.comment || '').trim().replace(/\s+/g, ' ').toLowerCase()}`;
    if (key && this.intakes.has(key)) return this.intakes.get(key);
    const filing = this.fileInner(input);
    if (!key) return filing;
    this.intakes.set(key, filing);
    try { return await filing; } finally { this.intakes.delete(key); }
  }

  async fileInner({ appId, comment, screenshotPath }) {
    const app = this.app(appId);
    if (!app) throw new Error('Pick an app first');
    if (!app.repo) throw new Error(`${app.name} has no GitHub repo set`);
    if (!String(comment || '').trim()) throw new Error('Write a comment first');
    const settings = this.getConfig().settings;
    const pendingItem = { id: `p${Date.now()}`, appId, title: tickets.rawTitle(comment), step: 'Filing' };
    this.pending.push(pendingItem);
    this.emit('change');
    const step = (s) => { pendingItem.step = s; this.emit('change'); };

    const controller = new AbortController();
    const { signal } = controller;
    try {
      await this.ensureLabels(app.repo);
      // Avoid creating an indistinguishable second ticket when a client
      // retries after losing its response. The in-flight map above closes the
      // concurrent race before this read reaches GitHub.
      const normalized = String(comment).trim().replace(/\s+/g, ' ').toLowerCase();
      const matches = (await this.gh.listIssues(app.repo, labels.BASE)).filter((item) =>
        String(tickets.originalComment(item.body) || '').trim().replace(/\s+/g, ' ').toLowerCase() === normalized,
      );
      if (matches.length) {
        const parent = matches.find((item) => !tickets.partParent(item.body));
        await this.refreshAfterFiling(appId);
        return parent || await this.gh.getIssue(app.repo, tickets.partParent(matches[0].body));
      }
      let screenshotName = null;
      let localShot = null;
      let screenshotUrl = null;
      if (screenshotPath && fs.existsSync(screenshotPath)) {
        screenshotName = `${new Date().toISOString().replace(/[:.]/g, '-')}.png`;
        localShot = path.join(this.screensDir(), screenshotName);
        fs.copyFileSync(screenshotPath, localShot);
        step('Uploading screenshot');
        try {
          screenshotUrl = await this.gh.uploadScreenshot(app.repo, localShot, screenshotName);
        } catch (err) {
          this.emit('warn', report(err, { what: 'Uploading the screenshot', tried: 'Factory filed the ticket without it and kept the image on this Mac', action: '' }).message);
        }
      }

      step('Creating issue');
      const issue = await this.gh.createIssue(app.repo, {
        title: tickets.rawTitle(comment),
        body: tickets.formatBody({ comment, screenshotUrl, appName: app.name, screenshotName }),
        labels: labels.withState([], 'drafting'),
      });

      if (!Number.isSafeInteger(issue?.number) || issue.number <= 0) {
        throw new Error('GitHub did not confirm a filed ticket.');
      }
      this.pending = this.pending.filter((p) => p !== pendingItem);
      Object.assign(pendingItem, { number: issue.number, repo: app.repo, controller });
      this.writing.add(pendingItem);
      this.cacheIssue(appId, issue);
      const draft = await this.writeUp(app, comment, localShot, issue.number, false, signal);
      signal.throwIfAborted();

      const state = settings.autoApprove ? 'approved' : 'draft';
      const children = [];
      let split = !!draft?.parts?.length;
      if (split) {
        try {
          for (const part of draft.parts) {
            signal.throwIfAborted();
            // A child whose create response is lost must stay out of the queue.
            const child = await this.gh.createIssue(app.repo, {
              title: part.title,
              body: tickets.formatBody({ comment, draft: part, screenshotUrl, appName: app.name, screenshotName, parent: issue.number }),
              labels: [],
            });
            children.push({ number: child.number, labels: labels.withSize(labels.withState([], state), part.size) });
          }
          signal.throwIfAborted();
          await this.gh.comment(app.repo, issue.number, `Factory split this into smaller tickets: ${children.map((child) => `#${child.number}`).join(', ')}.`);
          // Persist the intended labels before GitHub can mark the parent split.
          this.saveSplitChildren(this.splitChildrenFile(app.repo, issue.number), children);
        } catch (err) {
          split = false;
          await Promise.allSettled(children.map((child) => this.gh.updateIssue(app.repo, child.number, { state: 'closed', state_reason: 'not_planned' })));
          this.emit('warn', report(err, { what: `Splitting ticket #${issue.number}`, tried: 'Factory kept the full request on the original ticket', action: '' }).message);
        }
      }
      const issueLabels = labels.withState(issue.labels, split ? 'split' : state);
      const fields = { labels: draft?.size ? labels.withSize(issueLabels, draft.size) : issueLabels };
      if (draft && draft.parts !== null && (!draft.parts.length || split)) {
        fields.title = draft.title;
        fields.body = tickets.formatBody({ comment, draft, screenshotUrl, appName: app.name, screenshotName });
      }
      signal.throwIfAborted();
      const updated = await this.gh.updateIssue(app.repo, issue.number, fields);
      if (updated?.number !== issue.number) throw new Error('GitHub did not confirm the ticket update.');
      this.cacheIssue(appId, updated);
      await this.refreshAfterFiling(appId);
      return signal.aborted ? null : updated;
    } catch (err) {
      if (signal.aborted) return null;
      throw err;
    } finally {
      this.writing.delete(pendingItem);
      if (signal.aborted) void this.refresh(appId);
      this.pending = this.pending.filter((p) => p !== pendingItem);
      this.emit('change');
    }
  }

  async refreshAfterFiling(appId) {
    // A failed refresh does not undo a confirmed GitHub write.
    await this.refresh(appId).catch((err) => console.error('Could not refresh filed ticket:', err.message));
  }

  // Has an engine turn the owner's words into a polished ticket. Tries twice.
  async writeUp(app, comment, localShot, issueNumber = 0, scoped = false, signal) {
    const key = `${app.repo}#${issueNumber}`;
    const failed = (why) => { this.writeFailures.set(key, why); return null; };
    let why = 'No engine returned a usable write-up after two attempts.';
    this.writeFailures.delete(key);
    for (let attempt = 0; attempt < 2; attempt++) {
      await this.providerUsage.refresh(app.path);
      const engineId = await this.draftEngine(app);
      signal?.throwIfAborted();
      if (!engineId) return failed('no installed engine can write tickets right now. Check the engine is installed, signed in and within its usage limit in Settings.');
      const settings = this.getConfig().settings;
      const gate = spendGate(this.ledger.ticket(app.repo, issueNumber), settings);
      if (!gate.ok) return failed(`${gate.reason || 'This ticket has used its engine allowance'}. Raise the limit in Settings.`);
      const admission = this.providerUsage.admit(engineId, settings);
      if (!admission.ok) return failed(`${admission.reason || `${engineId} is at its usage limit`}. Try again after it resets.`);
      try {
        const simple = String(comment || '').trim().length < 500;
        const modelRole = simple ? 'small' : 'normal';
        const model = engineId === 'claude' ? (simple ? (settings.fastModel || null) : (settings.normalModel || null))
          : engineId === 'codex' ? (settings[ROLE_SETTINGS[modelRole]] || null) : null;
        const res = await this.runEngine({
          engineId,
          signal,
          mode: 'draft',
          prompt: tickets.draftPrompt({
            appName: app.name,
            comment,
            screenshotPath: localShot ? engines.screenshotRef(engineId, localShot) : null,
            economical: simple,
            scoped,
          }),
          cwd: app.path,
          screenshot: localShot,
          addDirs: localShot ? [this.screensDir()] : [],
          customEngines: settings.customEngines,
          workDir: path.join(this.dataDir, 'runs'),
          timeoutMs: 5 * 60 * 1000,
          model,
          modelRole,
          effort: engineId === 'codex' ? settings.codexEffort : null,
          codexModels: this.codexModels,
        });
        this.providerUsage.observe(engineId, res.quotaWindows);
        const prior = this.ledger.ticket(app.repo, issueNumber);
        const error = res.stderr || res.error || res.text || '';
        const limited = !res.ok && /rate limit|too many requests|quota|five[ -]?hour|usage limit|limit.*reset|reset.*limit/i.test(error);
        const row = { repo: app.repo, issue: issueNumber, stage: 'intake', attempt: (prior.stageAttempts.intake || 0) + 1, engine: engineId };
        const effortOf = (reply) => reply.effort || (engineId === 'claude' ? 'default' : engineId === 'codex' ? settings.codexEffort : null);
        for (const failed of res.rejected || []) {
          this.ledger.record({ ...row, model: failed.model, effort: failed.effort, usage: failed.usage, outcome: 'failed', reason: 'model-unavailable', durationMs: failed.durationMs });
        }
        this.ledger.record({ ...row, model: res.model || model, effort: effortOf(res), usage: res.usage, outcome: res.ok ? 'success' : 'failed', reason: res.ok ? null : res.modelUnavailable ? 'model-unavailable' : limited ? 'rate-limited' : 'intake-failed', durationMs: res.durationMs });
        // The gate now skips Codex, so the next pass can use another engine.
        if (res.modelUnavailable) { why = `${engineId} refused the chosen model. Pick another in Settings.`; continue; }
        if (!res.ok) why = `${engineId} stopped with: ${redact(error).split('\n').map((line) => line.trim()).filter((line) => line && !line.startsWith('{')).pop()?.slice(0, 240) || `exit ${res.code}`}.`;
        if (limited) {
          setProviderCooldown(this.dataDir, engineId, quotaResetAt(error));
          continue;
        }
        const draft = res.ok ? tickets.parseDraft(res.text) : null;
        if (draft) return draft;
      } finally {
        admission.release();
      }
    }
    return failed(why);
  }

  // Rewrites an existing ticket's title and body (and its open PR's title)
  // from the owner's original words, keeping labels and the screenshot.
  async tidy(appId, number) {
    const app = this.app(appId);
    const issue = await this.gh.getIssue(app.repo, number);
    const comment = tickets.originalComment(issue.body) || `${issue.title}\n\n${issue.body || ''}`;
    const meta = tickets.readMeta(issue.body) || {};
    const screenshotUrl = (String(issue.body || '').match(/!\[Screenshot\]\((\S+?)\)/) || [])[1] || null;
    const localShot = this.localScreenshot(issue);
    const parent = tickets.partParent(issue.body);
    const scope = parent ? `${issue.title}\n\n${tickets.partDetails(issue.body)}` : comment;
    const draft = await this.writeUp({ ...app, engine: labels.engineOf(issue.labels) || app.engine }, scope, localShot, number, !!parent);
    if (!draft) {
      const why = this.writeFailures.get(`${app.repo}#${number}`) || 'No engine returned a usable write-up.';
      throw new Error(`Writing up ticket #${number} failed: ${why} The ticket is unchanged.`);
    }
    await this.gh.updateIssue(app.repo, number, {
      title: draft.title,
      body: tickets.formatBody({ comment, draft, screenshotUrl, appName: meta.app || app.name, screenshotName: meta.screenshot || null, parent }),
    });
    const owner = app.repo.split('/')[0];
    const prs = (await this.gh.api(`repos/${app.repo}/pulls?state=open&head=${owner}:${encodeURIComponent(`factory/issue-${number}`)}`)) || [];
    for (const pr of prs) await this.gh.updatePull(app.repo, pr.number, { title: draft.title });
    await this.refresh(appId);
    return draft;
  }

  async tidyAll(appId) {
    const items = this.issues[appId]?.items || [];
    const results = [];
    for (const t of items) {
      if (t.state === 'drafting' || t.state === 'working') continue;
      try {
        await this.tidy(appId, t.number);
        results.push({ number: t.number, ok: true });
      } catch (err) {
        results.push({ number: t.number, ok: false, error: err.message });
      }
    }
    return results;
  }

  localScreenshot(issue) {
    const meta = tickets.readMeta(issue.body);
    if (!meta || !meta.screenshot) return null;
    const p = path.join(this.screensDir(), path.basename(meta.screenshot));
    return fs.existsSync(p) ? p : null;
  }

  async refresh(appId) {
    const app = this.app(appId);
    if (!app || !app.repo) return;
    const key = app.repo.toLowerCase();
    const refreshing = (this.refreshes.get(key) || Promise.resolve()).then(() => this.refreshApp(appId, app.repo));
    this.refreshes.set(key, refreshing);
    try { await refreshing; } finally {
      if (this.refreshes.get(key) === refreshing) this.refreshes.delete(key);
    }
  }

  splitChildrenFile(repo, number) {
    return path.join(this.dataDir, 'split-children', encodeURIComponent(repo.toLowerCase()), `${number}.json`);
  }

  saveSplitChildren(file, children) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(children));
    fs.renameSync(`${file}.tmp`, file);
  }

  async finishSplitChildren(repo, items) {
    const visible = new Set(items.map((item) => item.number));
    for (const parent of items.filter((item) => !item.closed && item.labels.includes(labels.STATES.split))) {
      const file = this.splitChildrenFile(repo, parent.number);
      let children;
      try {
        children = JSON.parse(fs.readFileSync(file, 'utf8'));
      } catch (err) {
        if (err.code === 'ENOENT') continue;
        throw err;
      }
      const pending = [];
      for (const child of children) {
        if (visible.has(child.number)) continue;
        for (let attempt = 0; attempt < 3; attempt++) {
          if (attempt > 0) await delay(10);
          try {
            // Recheck on retry in case the previous write succeeded or a person intervened.
            const issue = await this.gh.getIssue(repo, child.number);
            if (issue.state === 'closed') break;
            const names = labels.names(issue.labels);
            if (names.includes(labels.BASE)) items.push(summarize(issue));
            if (names.length > 0) break;
            await this.gh.setIssueLabels(repo, child.number, child.labels);
            items.push(summarize({ ...issue, labels: child.labels }));
            break;
          } catch {
            if (attempt === 2) pending.push(child);
          }
        }
      }
      if (!pending.length) fs.unlinkSync(file);
      else if (pending.length < children.length) this.saveSplitChildren(file, pending);
    }
  }

  cacheIssue(appId, issue) {
    const data = this.issues[appId];
    const item = summarize(issue);
    this.issues[appId] = { ...data, items: [...(data?.items || []).filter((t) => t.number !== item.number), item] };
    this.emit('change');
  }

  async refreshApp(appId, repo) {
    const before = new Map((this.issues[appId]?.items || []).map((item) => [item.number, item]));
    try {
      // Keep closed Factory tickets visible as completed evidence: their
      // merged usage is useful after GitHub closes a Fixes-linked issue.
      const items = (await this.gh.listIssues(repo, labels.BASE, 'all')).map(summarize);
      await this.finishSplitChildren(repo, items);
      const listed = new Map(items.map((item) => [item.number, item]));
      // The list can lag behind issue creation or an update.
      for (const item of before.values()) {
        const current = listed.get(item.number);
        if (current && !(item.closed && !current.closed) && !(Date.parse(item.updatedAt) > Date.parse(current.updatedAt))) continue;
        if (!current && item.closed) continue;
        const issue = await this.gh.getIssue(repo, item.number).catch((err) => {
          if (err.status === 404) return null;
          throw err;
        });
        if (labels.names(issue?.labels).includes(labels.BASE)) listed.set(item.number, summarize(issue));
      }
      for (const t of listed.values()) {
        // A ticket left half-written (Factory quit while writing it up) becomes a draft.
        const pendingHere = [...this.writing].some((p) => p.repo === repo && p.number === t.number);
        if (!t.closed && t.state === 'drafting' && !pendingHere && Date.now() - Date.parse(t.updatedAt) > 10 * 60 * 1000) {
          await this.gh.setIssueLabels(repo, t.number, labels.withState(t.labels, 'draft'));
          t.state = 'draft';
        }
        // Show why a ticket needs help without opening GitHub.
        if (t.state === 'needsHelp') t.reason = await this.helpReason(repo, t.number);
      }
      for (const item of this.issues[appId]?.items || []) {
        if (item !== before.get(item.number)) listed.set(item.number, item);
      }
      this.issues[appId] = { items: [...listed.values()], error: null, at: Date.now() };
      this.emit('refreshed', repo, this.issues[appId].items);
    } catch (err) {
      const { message } = report(err, { what: `Loading tickets for ${repo}`, retries: true,
        tried: 'Factory kept the last list it loaded' });
      this.issues[appId] = { items: this.issues[appId]?.items || [], error: message, at: Date.now() };
    }
    this.emit('change');
  }

  async helpReason(repo, number) {
    const key = `${repo}#${number}`;
    this.reasons = this.reasons || {};
    try {
      const comments = (await this.gh.api(`repos/${repo}/issues/${number}/comments?per_page=100`)) || [];
      const last = comments.filter((c) => /^(Factory|GitHub checks|PR #|The change is on branch|.+ (isn't installed|finished without))/.test(c.body || '')).pop();
      this.reasons[key] = last ? last.body.replace(/\n---\n_Generated by[\s\S]*$/, '').trim() : null;
    } catch {}
    return this.reasons[key] || null;
  }

  async refreshAll() {
    for (const a of this.getConfig().apps) await this.refresh(a.id);
  }

  async setState(appId, number, state) {
    const app = this.app(appId);
    const issue = await this.gh.getIssue(app.repo, number);
    await this.gh.setIssueLabels(app.repo, number, labels.withState(issue.labels, state));
    await this.refresh(appId);
  }

  approve(appId, number) { return this.setState(appId, number, 'approved'); }
  retry(appId, number) { return this.setState(appId, number, 'approved'); }

  async edit(appId, number, { title, body }) {
    const app = this.app(appId);
    await this.gh.updateIssue(app.repo, number, { title, body });
    await this.refresh(appId);
  }

  async setEngine(appId, number, engineId) {
    const app = this.app(appId);
    const issue = await this.gh.getIssue(app.repo, number);
    await this.gh.setIssueLabels(app.repo, number, labels.withEngine(labels.names(issue.labels), engineId || null));
    await this.refresh(appId);
  }

  stopDraft(repo, number) {
    const writing = [...this.writing].find((item) => item.repo === repo && item.number === number);
    writing?.controller.abort();
    return !!writing;
  }

  async close(appId, number) {
    const app = this.app(appId);
    const signal = AbortSignal.timeout(20000);
    let issue = await this.gh.getIssue(app.repo, number, signal);
    if (issue?.state !== 'closed') {
      try {
        issue = await this.gh.updateIssue(app.repo, number, { state: 'closed', state_reason: 'not_planned' }, signal);
      } catch (err) {
        issue = await this.gh.getIssue(app.repo, number, signal).catch(() => null);
        if (issue?.state !== 'closed') throw err;
      }
    }
    if (issue?.state !== 'closed') throw new Error('GitHub did not confirm that the ticket was closed.');
    this.cacheIssue(appId, issue);
  }

  state() {
    return { tickets: this.issues, pendingTickets: this.pending };
  }
}

function summarize(i) {
  return {
    number: i.number,
    title: i.title,
    body: i.body || '',
    url: i.html_url,
    state: labels.stateOf(i.labels),
    engine: labels.engineOf(i.labels),
    labels: labels.names(i.labels),
    updatedAt: i.updated_at,
    closed: i.state === 'closed',
    stateReason: i.state_reason,
  };
}

module.exports = { TicketService, summarize };
