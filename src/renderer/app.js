/* global factory */
const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

let state = { apps: [], settings: {} };
let viewingId = null;
const views = {}; // other tabs register render functions here

document.querySelectorAll('.tab').forEach((t) =>
  t.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', x === t));
    document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${t.dataset.view}`));
    render();
  }),
);

function showTab(name) {
  document.querySelector(`.tab[data-view="${name}"]`)?.click();
}
if (location.hash) setTimeout(() => showTab(location.hash.slice(1)), 0);
factory.on('tab', showTab);

$('#add-app').addEventListener('click', async () => {
  const added = await factory.addApp();
  if (added) viewingId = added.id;
});

function checkPill(check) {
  if (!check) return '<span class="pill">Not checked yet</span>';
  const when = new Date(check.at).toLocaleTimeString();
  if (check.status === 'up-to-date') return `<span class="pill ok">Up to date · ${when}</span>`;
  if (check.status === 'updated') return `<span class="pill accent">Updated · ${when}</span>`;
  const cls = check.status === 'error' ? 'bad' : 'warn';
  return `<span class="pill ${cls}" title="${esc(check.reason)}">${esc(check.reason || check.status)}</span>`;
}

function renderAppList() {
  $('#app-list').innerHTML = state.apps
    .map(
      (a) => `<div class="item ${a.id === viewingId ? 'active' : ''}" data-id="${a.id}">
        <span class="dot ${a.status}"></span>
        <div><div>${esc(a.name)}</div><div class="sub">${esc(a.repo || 'no GitHub remote')}</div></div>
      </div>`,
    )
    .join('');
  document.querySelectorAll('#app-list .item').forEach((el) =>
    el.addEventListener('click', () => {
      viewingId = el.dataset.id;
      render();
      loadLogs();
    }),
  );
}

function renderAppDetail() {
  const a = state.apps.find((x) => x.id === viewingId);
  const el = $('#app-detail');
  if (!a) {
    el.innerHTML = `<div class="empty"><div>Add an app folder to get started.</div>
      <div class="muted">The factory runs it, keeps it on the latest main, and restarts it after merges.</div></div>`;
    return;
  }
  const running = a.status === 'running';
  el.innerHTML = `
    <div class="row">
      <span class="dot ${a.status}"></span><b>${esc(a.name)}</b>
      <span class="pill">${esc(a.status)}</span>${checkPill(a.check)}
      <span class="grow"></span>
      ${running ? '<button class="btn" data-act="stop">Stop</button><button class="btn" data-act="restart">Restart</button>'
                : '<button class="btn primary" data-act="start">Start</button>'}
      <button class="btn" data-act="check">Check now</button>
    </div>
    <div class="row">
      <label class="field grow">Run command<input id="f-run" value="${esc(a.runCommand)}" /></label>
      <label class="field">Branch<input id="f-branch" value="${esc(a.branch)}" size="8" /></label>
      <label class="field">GitHub repo<input id="f-repo" value="${esc(a.repo || '')}" placeholder="owner/name" /></label>
    </div>
    <div class="row muted">
      <label><input type="checkbox" id="f-pull" ${a.autoPull ? 'checked' : ''}/> Pull and restart when ${esc(a.branch)} changes</label>
      <span class="grow"></span>
      <button class="btn" data-act="reveal">Open folder</button>
      <button class="btn danger" data-act="remove">Remove</button>
    </div>
    <div class="logs" id="logs"></div>`;
  el.querySelectorAll('[data-act]').forEach((b) =>
    b.addEventListener('click', async () => {
      const act = b.dataset.act;
      if (act === 'remove' && !confirm(`Remove ${a.name} from the factory? Its folder is not touched.`)) return;
      const fn = { start: 'startApp', stop: 'stopApp', restart: 'restartApp', check: 'checkApp', reveal: 'revealApp', remove: 'removeApp' }[act];
      await factory[fn](a.id);
    }),
  );
  const save = () =>
    factory.updateApp(a.id, {
      runCommand: $('#f-run').value.trim(),
      branch: $('#f-branch').value.trim() || 'main',
      repo: $('#f-repo').value.trim() || null,
      autoPull: $('#f-pull').checked,
    });
  ['#f-run', '#f-branch', '#f-repo'].forEach((s) => $(s).addEventListener('change', save));
  $('#f-pull').addEventListener('change', save);
}

function logLine(entry) {
  return `<div class="${entry.kind}">${esc(entry.line)}</div>`;
}

async function loadLogs() {
  const box = $('#logs');
  if (!box || !viewingId) return;
  const lines = await factory.logs(viewingId);
  box.innerHTML = lines.map(logLine).join('');
  box.scrollTop = box.scrollHeight;
}

factory.onLog(({ id, entry }) => {
  if (id !== viewingId) return;
  const box = $('#logs');
  if (!box) return;
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
  box.insertAdjacentHTML('beforeend', logLine(entry));
  if (atBottom) box.scrollTop = box.scrollHeight;
});

// Everything in the menu-bar menu is also here, for when the icon is hidden.
function renderQuick() {
  const s = state.settings || {};
  const box = (key, label) => `<label class="${s[key] ? 'on' : ''}"><input type="checkbox" data-q="${key}" ${s[key] ? 'checked' : ''}/>${label}</label>`;
  $('#quick').innerHTML = `${box('autoApprove', 'Auto-approve')}${box('autoMerge', 'Auto-merge')}
    <button class="btn primary" id="q-feedback">Give feedback</button>
    <button class="btn" id="q-quit" title="Stops Factory and the apps it is running">Quit</button>`;
  document.querySelectorAll('[data-q]').forEach((el) => el.addEventListener('change', () => factory.setSetting(el.dataset.q, el.checked)));
  $('#q-feedback').addEventListener('click', () => factory.invoke('feedback:start'));
  $('#q-quit').addEventListener('click', () => factory.quit());
}

function render() {
  renderQuick();
  if (!viewingId || !state.apps.some((a) => a.id === viewingId)) viewingId = state.selectedAppId || state.apps[0]?.id || null;
  renderAppList();
  const focused = document.activeElement?.id;
  if (!focused || !focused.startsWith('f-')) {
    renderAppDetail();
    loadLogs();
  }
  for (const fn of Object.values(views)) fn(state);
}

window.factoryUI = { views, esc, $, getState: () => state, render };

factory.onState((s) => { state = s; render(); });
factory.state().then((s) => { state = s; render(); });
