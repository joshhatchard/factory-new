// GitHub access through the GitHub CLI (`gh`) and its existing login.
// No tokens are read or stored by the factory.
const fs = require('node:fs');
const { runFile } = require('./shell');
const { validScopePath } = require('./efficiency');

const SCREENSHOT_BRANCH = 'factory-screenshots';

function makeGh(exec = (args, opts) => runFile('gh', args, opts)) {
  async function api(path, { method = 'GET', body, allow404 = false, signal } = {}) {
    const args = ['api', '-X', method, '-H', 'Accept: application/vnd.github+json', path];
    if (body !== undefined) args.push('--input', '-');
    const r = await exec(args, { input: body !== undefined ? JSON.stringify(body) : undefined, timeoutMs: 60000, signal });
    if (r.code !== 0) {
      const text = (r.stdout || '') + (r.stderr || '');
      if (allow404 && /HTTP 404|Not Found/.test(text)) return null;
      const err = new Error(`GitHub ${method} ${path} failed: ${text.trim().slice(0, 400)}`);
      err.status = Number((text.match(/HTTP (\d{3})/) || [])[1]) || null;
      throw err;
    }
    const out = r.stdout.trim();
    return out ? JSON.parse(out) : null;
  }

  async function login() {
    try {
      return (await api('user')).login;
    } catch {
      return null;
    }
  }

  async function ensureLabels(repo, labels) {
    for (const { name, color, description } of labels) {
      try {
        await api(`repos/${repo}/labels`, { method: 'POST', body: { name, color, description } });
      } catch (err) {
        if (err.status !== 422) throw err; // 422 = already exists
      }
    }
  }

  const createIssue = (repo, { title, body, labels }) =>
    api(`repos/${repo}/issues`, { method: 'POST', body: { title, body, labels } });

  const updateIssue = (repo, number, fields, signal) =>
    api(`repos/${repo}/issues/${number}`, { method: 'PATCH', body: fields, signal });

  const getIssue = (repo, number, signal) => api(`repos/${repo}/issues/${number}`, { signal });

  const setIssueLabels = (repo, number, labels) =>
    api(`repos/${repo}/issues/${number}/labels`, { method: 'PUT', body: { labels } });

  const comment = (repo, number, body) =>
    api(`repos/${repo}/issues/${number}/comments`, { method: 'POST', body: { body } });

  async function listIssues(repo, label = 'factory', state = 'open') {
    const items = [];
    for (let page = 1; page <= 100; page++) {
      const batch = await api(`repos/${repo}/issues?state=${encodeURIComponent(state)}&labels=${encodeURIComponent(label)}&per_page=100&page=${page}`);
      // A malformed page is incomplete data, not permission to silently skip
      // tickets. Callers can surface the error and retry on the next poll.
      if (!Array.isArray(batch)) throw new Error('GitHub issues response was incomplete');
      items.push(...batch);
      if (batch.length < 100) break;
    }
    return items.filter((i) => !i.pull_request);
  }

  // Store a screenshot on a side branch of the same repo and return a link
  // that works in the issue for anyone with access to the (private) repo.
  async function uploadScreenshot(repo, filePath, name) {
    const repoInfo = await api(`repos/${repo}`);
    const ref = await api(`repos/${repo}/git/ref/heads/${SCREENSHOT_BRANCH}`, { allow404: true });
    if (!ref) {
      const base = await api(`repos/${repo}/git/ref/heads/${repoInfo.default_branch}`);
      await api(`repos/${repo}/git/refs`, {
        method: 'POST',
        body: { ref: `refs/heads/${SCREENSHOT_BRANCH}`, sha: base.object.sha },
      });
    }
    const path = `.factory/screens/${name}`;
    await api(`repos/${repo}/contents/${path}`, {
      method: 'PUT',
      body: {
        message: `Factory screenshot ${name}`,
        content: fs.readFileSync(filePath).toString('base64'),
        branch: SCREENSHOT_BRANCH,
      },
    });
    return `https://github.com/${repo}/blob/${SCREENSHOT_BRANCH}/${path}?raw=true`;
  }

  const createPull = (repo, { title, body, head, base }) =>
    api(`repos/${repo}/pulls`, { method: 'POST', body: { title, body, head, base } });

  const getPull = (repo, number) => api(`repos/${repo}/pulls/${number}`);

  async function pullPaths(repo, pr) {
    const base = pr.base?.sha;
    const head = pr.head?.sha;
    const count = pr.changed_files;
    const sha = (value) => typeof value === 'string' && /^[a-f0-9]{40}$/i.test(value);
    // Compare immutable commits. GitHub returns the full file list on page
    // one, up to 300 entries. The PR count must confirm it is complete.
    if (!sha(base) || !sha(head) || !Number.isInteger(count) || count < 1 || count > 300) return null;
    const files = (await api(`repos/${repo}/compare/${base}...${head}?per_page=1&page=1`))?.files;
    if (!Array.isArray(files) || files.length !== count) return null;
    const names = new Set();
    const paths = new Set();
    for (const file of files) {
      if (!validScopePath(file?.filename) || names.has(file.filename)
        || !['added', 'removed', 'modified', 'renamed', 'copied', 'changed', 'unchanged'].includes(file.status)) return null;
      names.add(file.filename);
      paths.add(file.filename);
      if (file.status === 'renamed' || file.status === 'copied' || file.previous_filename != null) {
        if (!validScopePath(file.previous_filename)) return null;
        paths.add(file.previous_filename);
      }
    }
    return [...paths];
  }

  // Squash if the repo allows it, otherwise fall back to the methods it does allow.
  async function mergePull(repo, number, expectedSha) {
    let lastErr;
    for (const method of ['squash', 'merge', 'rebase']) {
      try {
        return await api(`repos/${repo}/pulls/${number}/merge`, { method: 'PUT', body: { merge_method: method, sha: expectedSha } });
      } catch (err) {
        lastErr = err;
        if (err.status !== 405 || !/merge method|not allowed/i.test(err.message)) throw err;
      }
    }
    throw lastErr;
  }

  const updatePull = (repo, number, fields) => api(`repos/${repo}/pulls/${number}`, { method: 'PATCH', body: fields });

  // Combined result of GitHub checks on a commit: 'success' | 'pending' | 'failure' | 'none'
  async function checksState(repo, sha, { details = false, base } = {}) {
    const result = (state, notStarted = false, queuedAt = null, extra = {}) => details ? { state, notStarted, queuedAt, ...extra } : state;
    const runResponse = await api(`repos/${repo}/commits/${sha}/check-runs?per_page=100`);
    const status = await api(`repos/${repo}/commits/${sha}/status`);
    if (!Array.isArray(runResponse?.check_runs) || !Array.isArray(status?.statuses)
      || Number(runResponse.total_count) > runResponse.check_runs.length
      || Number(status.total_count) > status.statuses.length) return result('pending', false, null, { unknown: true });
    const runs = runResponse.check_runs;
    const statuses = status.statuses;

    const failed = runs.some((r) => r.status === 'completed' && !['success', 'neutral', 'skipped'].includes(r.conclusion))
      || statuses.some((s) => ['failure', 'error'].includes(s.state));
    if (failed) return result('failure');
    if (!runs.length && !statuses.length) return result('none', true);
    const reported = new Set([...runs.map((run) => run.name), ...statuses.map((entry) => entry.context)]);
    let missing = false;
    if (details && base) {
      // The branch includes classic protection contexts. Active rulesets
      // expose their required contexts separately.
      const branch = encodeURIComponent(base);
      const [info, rules] = await Promise.all([
        api(`repos/${repo}/branches/${branch}`).catch(() => null),
        api(`repos/${repo}/rules/branches/${branch}`).catch(() => null),
      ]);
      const required = [
        ...(info?.protection?.required_status_checks?.contexts || []),
        ...(Array.isArray(rules) ? rules.flatMap((rule) => rule.type === 'required_status_checks'
          ? (rule.parameters?.required_status_checks || []).map((check) => check.context) : []) : []),
      ];
      missing = required.some((context) => !reported.has(context));
    }
    const queued = runs.filter((run) => ['queued', 'requested', 'waiting', 'pending'].includes(run.status));
    const times = queued.map((run) => Date.parse(run.created_at || run.started_at)).filter(Number.isFinite);
    const queuedAt = times.length ? Math.min(...times) : null;
    const pending = runs.some((r) => r.status !== 'completed') || statuses.some((s) => s.state === 'pending');
    // Neutral and skipped checks never prove a branch is safe to merge. At
    // least one actual successful check/status must have completed.
    const succeeded = runs.some((r) => r.status === 'completed' && r.conclusion === 'success')
      || statuses.some((s) => s.state === 'success');
    return result(!succeeded || pending || missing ? 'pending' : 'success', missing || !!queued.length, queuedAt);
  }

  // Failed check runs on a commit, with the end of each GitHub Actions log.
  async function failedChecks(repo, sha) {
    const runs = (await api(`repos/${repo}/commits/${sha}/check-runs?per_page=100`)).check_runs || [];
    const failed = runs.filter((r) => r.status === 'completed' && ['failure', 'timed_out'].includes(r.conclusion));
    const out = [];
    for (const r of failed.slice(0, 3)) {
      let log = '';
      if (r.app && r.app.slug === 'github-actions') {
        const res = await exec(['api', `repos/${repo}/actions/jobs/${r.id}/logs`], { timeoutMs: 60000 });
        if (res.code === 0) log = logTail(res.stdout);
      }
      out.push({ name: r.name, summary: (r.output && (r.output.summary || r.output.title)) || '', log, url: r.html_url });
    }
    return out;
  }

  return {
    failedChecks, api, login, ensureLabels, createIssue, updateIssue, getIssue, setIssueLabels, comment, listIssues,
    uploadScreenshot, createPull, getPull, pullPaths, mergePull, updatePull, checksState,
  };
}

// The useful part of a GitHub Actions log: lines that mention a failure, plus the end.
function logTail(text, max = 3000) {
  const lines = String(text || '')
    .split('\n')
    .map((l) => l.replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z\s?/, '').replace(/\x1b\[[0-9;]*m/g, ''))
    .filter((l) => l.trim() && !l.startsWith('##[group]') && !l.startsWith('##[endgroup]'));
  const hits = lines.filter((l) => /error|fail|expect|✘|×|assert|timed out/i.test(l)).slice(-25);
  const end = lines.slice(-15);
  const picked = [...new Set([...hits, ...end])].join('\n');
  return picked.length > max ? picked.slice(-max) : picked;
}

module.exports = { makeGh, logTail, SCREENSHOT_BRANCH };
