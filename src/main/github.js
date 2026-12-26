// GitHub access through the GitHub CLI (`gh`) and its existing login.
// No tokens are read or stored by the factory.
const fs = require('node:fs');
const { runFile } = require('./shell');

const SCREENSHOT_BRANCH = 'factory-screenshots';

function makeGh(exec = (args, opts) => runFile('gh', args, opts)) {
  async function api(path, { method = 'GET', body, allow404 = false } = {}) {
    const args = ['api', '-X', method, '-H', 'Accept: application/vnd.github+json', path];
    if (body !== undefined) args.push('--input', '-');
    const r = await exec(args, { input: body !== undefined ? JSON.stringify(body) : undefined, timeoutMs: 60000 });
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

  const updateIssue = (repo, number, fields) =>
    api(`repos/${repo}/issues/${number}`, { method: 'PATCH', body: fields });

  const getIssue = (repo, number) => api(`repos/${repo}/issues/${number}`);

  const setIssueLabels = (repo, number, labels) =>
    api(`repos/${repo}/issues/${number}/labels`, { method: 'PUT', body: { labels } });

  const comment = (repo, number, body) =>
    api(`repos/${repo}/issues/${number}/comments`, { method: 'POST', body: { body } });

  async function listIssues(repo, label = 'factory') {
    const items = await api(`repos/${repo}/issues?state=open&labels=${encodeURIComponent(label)}&per_page=100`);
    return (items || []).filter((i) => !i.pull_request);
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

  const mergePull = (repo, number) =>
    api(`repos/${repo}/pulls/${number}/merge`, { method: 'PUT', body: { merge_method: 'squash' } });

  // Combined result of GitHub checks on a commit: 'success' | 'pending' | 'failure' | 'none'
  async function checksState(repo, sha) {
    const runs = (await api(`repos/${repo}/commits/${sha}/check-runs?per_page=100`)).check_runs || [];
    const status = await api(`repos/${repo}/commits/${sha}/status`);
    const statuses = status.statuses || [];
    if (!runs.length && !statuses.length) return 'none';
    const failed = runs.some((r) => r.status === 'completed' && !['success', 'neutral', 'skipped'].includes(r.conclusion))
      || statuses.some((s) => ['failure', 'error'].includes(s.state));
    if (failed) return 'failure';
    const pending = runs.some((r) => r.status !== 'completed') || statuses.some((s) => s.state === 'pending');
    return pending ? 'pending' : 'success';
  }

  return {
    api, login, ensureLabels, createIssue, updateIssue, getIssue, setIssueLabels, comment, listIssues,
    uploadScreenshot, createPull, getPull, mergePull, checksState,
  };
}

module.exports = { makeGh, SCREENSHOT_BRANCH };
