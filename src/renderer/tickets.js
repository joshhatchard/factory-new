/* global factory, factoryUI */
(() => {
  const { views, esc } = factoryUI;
  const root = document.querySelector('#view-tickets');
  let appId = null;
  let editing = null; // issue number being edited
  let engineList = [];

  const STATE_LABEL = {
    new: ['New', ''], drafting: ['Writing up', ''], draft: ['Needs approval', 'warn'], approved: ['Queued', 'accent'],
    working: ['Engine working', 'accent'], prOpen: ['PR open', 'ok'], needsHelp: ['Needs help', 'bad'], split: ['Split up', ''],
  };

  factory.invoke('engines:list').then((l) => { engineList = l; render(factoryUI.getState()); }).catch(() => {});

  function act(fn) {
    return async (...args) => {
      try { await fn(...args); } catch (err) { alert(err.message); }
    };
  }

  // Plain text with code blocks and **bold** from a Factory comment.
  function formatReason(text) {
    const parts = String(text).split(/```/);
    return parts
      .map((p, i) => (i % 2 ? `<pre>${esc(p.replace(/^\n|\n$/g, ''))}</pre>` : esc(p).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\n/g, '<br>')))
      .join('');
  }

  function size(t) {
    const l = (t.labels || []).find((x) => x.startsWith('size:'));
    return l ? `<span class="pill">${esc(l.slice(5))}</span>` : '';
  }

  function ticketRow(t) {
    const mem = factoryUI.getState().fixer?.memory?.[`${(factoryUI.getState().apps || []).find((a) => a.id === appId)?.repo}#${t.number}`];
    const [label, cls] = factoryTicketState.label(t, mem);
    const engineOptions = ['<option value="">Default engine</option>']
      .concat(engineList.map((e) => `<option value="${e.id}" ${t.engine === e.id ? 'selected' : ''}>${esc(e.name)}</option>`))
      .join('');
    if (editing === t.number) {
      return `<div class="card" data-n="${t.number}">
        <input class="e-title" value="${esc(t.title)}" />
        <textarea class="e-body" rows="12">${esc(t.body)}</textarea>
        <div class="row"><span class="grow"></span>
          <button class="btn" data-act="cancel-edit">Cancel</button>
          <button class="btn primary" data-act="save">Save</button></div>
      </div>`;
    }
    const actions = [];
    if (!t.closed && (t.state === 'draft' || t.state === 'new')) actions.push('<button class="btn primary" data-act="approve">Approve</button>');
    if (!t.closed && t.state === 'needsHelp') actions.push('<button class="btn" data-act="retry">Try again</button>');
    if (!t.closed && ['draft', 'new', 'needsHelp', 'approved'].includes(t.state)) actions.push('<button class="btn" data-act="edit">Edit</button>');
    if (!t.closed && !['drafting', 'working'].includes(t.state)) actions.push('<button class="btn" data-act="tidy" title="Rewrite the title and description">Tidy</button>');
    actions.push('<button class="btn" data-act="open">GitHub</button>');
    if (!t.closed) actions.push('<button class="btn danger" data-act="close" title="Close without fixing">Close</button>');
    const evidence = factoryUI.getState().fixer?.usage?.[`${(factoryUI.getState().apps || []).find((a) => a.id === appId)?.repo}#${t.number}`];
    const totals = evidence?.totals || {};
    const merged = evidence?.runs?.some((run) => run.stage === 'outcome' && run.outcome === 'merged');
    const usage = evidence ? `<div class="muted">${merged ? 'Merged outcome · ' : ''}Usage: ${totals.inputTokens ?? 'unknown'} in · ${totals.outputTokens ?? 'unknown'} out · ${totals.cacheReadTokens ?? 'unknown'} cached · ${evidence.paidAttempts ?? 'unknown'} paid calls · ${evidence.retries ?? 'unknown'} repair retries${mem?.brainRefreshDeferred ? ' · project map refresh deferred' : ''}${mem?.blockedReason ? ` · ${esc(mem.blockedReason)}` : ''}</div>` : (mem?.blockedReason ? `<div class="muted">${esc(mem.blockedReason)}</div>` : '');
    return `<div class="card" data-n="${t.number}">
      <div class="row"><span class="muted">#${t.number}</span><b class="grow">${esc(t.title)}</b>${size(t)}<span class="pill ${cls}">${label}</span></div>
      ${t.state === 'needsHelp' && t.reason ? `<div class="help"><b>Why it stopped</b><div>${formatReason(t.reason)}</div></div>` : ''}
      ${!t.closed && t.state === 'prOpen' && mem?.reviewVerdict === 'concerns' && mem.reviewOutcome ? `<div class="help"><b>What the reviewer found</b><div>${formatReason(mem.reviewOutcome)}</div></div>` : ''}
      ${usage}
      <div class="row"><select data-act="engine">${engineOptions}</select><span class="grow"></span>${actions.join('')}</div>
    </div>`;
  }

  function fixerCard(fixer, forApp) {
    if (!fixer) return '';
    const s = factoryUI.getState().settings || {};
    const mode = `<span class="pill ${s.autoApprove ? 'accent' : ''}">Auto-approve ${s.autoApprove ? 'on' : 'off'}</span>
      <span class="pill ${s.autoMerge ? 'accent' : ''}">Auto-merge ${s.autoMerge ? 'on' : 'off'}</span>
      ${s.fixerPaused ? '<span class="pill warn">Fixing paused</span>' : ''}`;
    const jobs = fixer.jobs || (fixer.current ? [fixer.current] : []);
    const cur = jobs[0];
    const line = jobs.length
      ? jobs.map((j) => `<div><b>${esc(j.engine)}</b> on #${j.number}${j.appId === forApp ? '' : ' (another app)'}: ${esc(j.step)}</div>`).join('')
      : '<span class="muted">No engine running</span>';
    const log = (fixer.log || []).slice(-12).map((l) => esc(l.line)).join('\n');
    return `<div class="card"><div class="row"><div>${line}</div><span class="grow"></span>${mode}</div>
      ${cur || fixer.lastError ? `<details><summary class="muted">Engine log</summary><div class="logs" style="min-height:0;max-height:220px">${log}</div></details>` : ''}</div>`;
  }

  function render(state) {
    const apps = state.apps || [];
    if (!appId || !apps.some((a) => a.id === appId)) appId = state.selectedAppId || apps[0]?.id || null;
    if (editing && root.contains(document.activeElement) && document.activeElement.matches('.e-title,.e-body')) return;
    const data = (state.tickets || {})[appId] || { items: [] };
    const pending = (state.pendingTickets || []).filter((p) => p.appId === appId);
    const app = apps.find((a) => a.id === appId);
    root.innerHTML = `
      <aside>${apps.map((a) => `<div class="item ${a.id === appId ? 'active' : ''}" data-app="${a.id}"><div>${esc(a.name)}
        <div class="sub">${((state.tickets || {})[a.id]?.items || []).length} open</div></div></div>`).join('')}</aside>
      <div class="detail">
        <div class="row"><b>Tickets</b><span class="muted">${esc(app?.repo || '')}</span><span class="grow"></span>
          ${state.shortcutError ? `<span class="pill bad">${esc(state.shortcutError)}</span>` : ''}
          <button class="btn" id="t-tidy" title="Rewrite titles and descriptions of open tickets">Tidy all</button>
          <button class="btn" id="t-refresh">Refresh</button>
          <button class="btn primary" id="t-new">Give feedback</button></div>
        ${fixerCard(state.fixer, appId)}
        ${data.error ? `<div class="pill bad">${esc(data.error)}</div>` : ''}
        ${app && !app.repo ? '<div class="muted">Set this app\'s GitHub repo on the Apps tab to file tickets.</div>' : ''}
        ${pending.map((p) => `<div class="card"><div class="row"><b class="grow">${esc(p.title)}</b><span class="pill">${esc(p.step)}…</span></div></div>`).join('')}
        ${data.items.map(ticketRow).join('') || (pending.length ? '' : '<div class="empty">No open tickets. Press the shortcut on any screen to file one.</div>')}
      </div>`;

    root.querySelectorAll('[data-app]').forEach((el) => el.addEventListener('click', () => { appId = el.dataset.app; editing = null; render(factoryUI.getState()); }));
    root.querySelector('#t-refresh').addEventListener('click', act(() => factory.invoke('tickets:refresh', appId)));
    root.querySelector('#t-tidy').addEventListener('click', act(async (e) => {
      const b = e.currentTarget;
      b.disabled = true;
      b.textContent = 'Tidying…';
      const res = await factory.invoke('tickets:tidy-all', appId);
      const failed = res.filter((r) => !r.ok);
      if (failed.length) alert(`Tidied ${res.length - failed.length} of ${res.length}. ${failed.map((f) => `#${f.number}: ${f.error}`).join(' ')}`);
    }));
    root.querySelector('#t-new').addEventListener('click', () => factory.invoke('feedback:start'));
    root.querySelectorAll('.card[data-n]').forEach((card) => {
      const n = Number(card.dataset.n);
      const t = data.items.find((x) => x.number === n);
      card.querySelectorAll('button[data-act]').forEach((b) =>
        b.addEventListener('click', act(async () => {
          const a = b.dataset.act;
          if (a === 'approve') await factory.invoke('tickets:approve', appId, n);
          if (a === 'retry') await factory.invoke('tickets:retry', appId, n);
          if (a === 'tidy') { b.disabled = true; b.textContent = 'Tidying…'; await factory.invoke('tickets:tidy', appId, n); }
          if (a === 'open') factory.openUrl(t.url);
          if (a === 'close' && confirm(`Close #${n} without fixing?`)) await factory.invoke('tickets:close', appId, n);
          if (a === 'edit') { editing = n; render(factoryUI.getState()); }
          if (a === 'cancel-edit') { editing = null; render(factoryUI.getState()); }
          if (a === 'save') {
            await factory.invoke('tickets:edit', appId, n, { title: card.querySelector('.e-title').value, body: card.querySelector('.e-body').value });
            editing = null;
          }
        })),
      );
      const sel = card.querySelector('select[data-act="engine"]');
      sel?.addEventListener('change', act(() => factory.invoke('tickets:engine', appId, n, sel.value)));
    });
  }

  views.tickets = render;
})();
