/* global factory, factoryUI */
(() => {
  const { views, esc } = factoryUI;
  const root = document.querySelector('#settings');
  let engineList = [];
  let ghLogin = undefined;

  const loadEngines = () => factory.invoke('engines:list').then((l) => { engineList = l; render(factoryUI.getState()); });
  loadEngines().catch(() => {});
  factory.invoke('engines:gh').then((r) => { ghLogin = r.login; render(factoryUI.getState()); }).catch(() => (ghLogin = null));

  const sw = (key, title, desc, on) => `<label class="switch"><input type="checkbox" data-key="${key}" ${on ? 'checked' : ''}/>
    <div><b>${title}</b><span class="muted">${desc}</span></div></label>`;

  // KeyboardEvent -> Electron accelerator. Needs a modifier other than Shift.
  function toAccelerator(e) {
    const code = e.code || '';
    let key = null;
    if (/^Key[A-Z]$/.test(code)) key = code.slice(3);
    else if (/^Digit\d$/.test(code)) key = code.slice(5);
    else if (/^F\d{1,2}$/.test(code)) key = code;
    else if (code === 'Space') key = 'Space';
    else if (code === 'Period') key = '.';
    else if (code === 'Comma') key = ',';
    else if (code === 'Slash') key = '/';
    if (!key) return null;
    const mods = [];
    if (e.metaKey) mods.push('Command');
    if (e.ctrlKey) mods.push('Control');
    if (e.altKey) mods.push('Alt');
    if (e.shiftKey) mods.push('Shift');
    if (!mods.some((m) => m !== 'Shift') && !/^F\d/.test(key)) return null;
    return [...mods, key].join('+');
  }

  function render(state) {
    if (root.contains(document.activeElement) && document.activeElement.matches('input[type=text],input:not([type])')) return;
    const s = state.settings || {};
    const custom = s.customEngines || [];
    root.innerHTML = `
      ${sw('autoApprove', 'Auto-approve tickets', 'On: your comment becomes an approved ticket and an engine starts on it. Off: an engine writes the ticket and it waits for you to edit and approve it.', s.autoApprove)}
      ${sw('autoMerge', 'Auto-merge fixes', 'On: a fix PR merges once checks pass, and your app restarts on it. Off: PRs wait for you on GitHub.', s.autoMerge)}
      ${state.isMac ? sw('showInDock', 'Show in Dock', 'Adds Factory to the Dock as well as the menu bar, so you can always click it open.', s.showInDock) : ''}
      ${state.canOpenAtLogin ? sw('openAtLogin', 'Open at login', 'Starts Factory in the menu bar when you log in to your Mac.', s.openAtLogin) : ''}
      ${sw('fixerPaused', 'Pause fixing', 'Stops engines picking up new tickets. Tickets still get filed.', s.fixerPaused)}
      ${state.isMac ? `<div class="card">
        <b>Screen recording</b>
        <div>${state.screenPermission === 'granted' ? '<span class="pill ok">Allowed</span> Screenshots work.'
          : state.screenPermission === 'not-determined' ? '<span class="pill">Not asked yet</span> macOS asks the first time you give feedback.'
          : '<span class="pill bad">Not allowed</span> Feedback works without screenshots until you turn Factory on in System Settings, then restart Factory.'}</div>
        ${state.screenPermission === 'granted' ? '' : '<div class="row"><button class="btn" id="perm-open">Open System Settings</button><button class="btn" id="perm-restart">Restart Factory</button></div>'}
      </div>` : ''}
      <div class="card">
        <b>Feedback shortcut</b>
        <div class="row"><input id="s-shortcut" readonly value="${esc(s.shortcut)}" title="Click, then press the keys you want" />
          <button class="btn" id="s-shortcut-reset">Reset to ⌃⌥F</button></div>
        ${state.shortcutError ? `<div class="pill bad">${esc(state.shortcutError)}</div>` : '<div class="muted">Click the box and press the keys you want. Use at least one of ⌘ ⌃ ⌥ with a letter or number.</div>'}
        <div class="muted">You can always use <b>Give feedback…</b> in the menu bar instead.</div>
      </div>
      <div class="card">
        <b>Speed</b>
        <div class="row"><span class="grow">Tickets worked on at the same time</span>
          <select id="s-parallel">${[1, 2, 3, 4].map((n) => `<option ${Number(s.parallelTickets) === n ? 'selected' : ''}>${n}</option>`).join('')}</select></div>
        <div class="row"><span class="grow">Faster Claude model for small tickets</span><input id="s-fast" value="${esc(s.fastModel || '')}" size="10" placeholder="sonnet" /></div>
        <label class="row muted" style="flex-wrap:nowrap;align-items:flex-start"><input type="checkbox" data-key="fullLocalChecks" ${s.fullLocalChecks ? 'checked' : ''}/><span>Run slow checks (builds and screen tests) on this Mac too. Off: GitHub runs them, and Factory fixes any failure once by itself.</span></label>
      </div>
      <div class="card">
        <b>Engine</b>
        <div class="muted">Runs on this Mac with your own login. Each app can pick its own, and each ticket can override it.</div>
        <div class="row"><select id="s-engine">${engineList.map((e) => `<option value="${e.id}" ${s.defaultEngine === e.id ? 'selected' : ''}>${esc(e.name)}${e.installed ? '' : ' (not found)'}</option>`).join('')}</select>
          <button class="btn" id="s-engines-refresh">Check again</button></div>
        <div class="muted">Custom engines get the prompt on stdin, plus FACTORY_MODE, FACTORY_PROMPT_FILE, FACTORY_SCREENSHOT and FACTORY_OUTPUT_FILE.</div>
        ${custom.map((c, i) => `<div class="row"><code>${esc(c.id)}</code><span>${esc(c.name || '')}</span><code class="grow muted">${esc(c.command)}</code><button class="btn danger" data-rm="${i}">Remove</button></div>`).join('')}
        <div class="row">
          <input id="c-id" placeholder="id, e.g. opencode" size="12" />
          <input id="c-name" placeholder="Name" size="12" />
          <input id="c-cmd" class="grow" placeholder="Command, e.g. opencode run" />
          <button class="btn" id="c-add">Add engine</button>
        </div>
      </div>
      <div class="card">
        <b>Per-app engine</b>
        ${(state.apps || []).map((a) => `<div class="row"><span class="grow">${esc(a.name)}</span><select data-app-engine="${a.id}">
          <option value="">Use default</option>${engineList.map((e) => `<option value="${e.id}" ${a.engine === e.id ? 'selected' : ''}>${esc(e.name)}</option>`).join('')}</select></div>`).join('') || '<span class="muted">No apps yet.</span>'}
      </div>
      <div class="card">
        <b>GitHub</b>
        <div>${ghLogin === undefined ? 'Checking…' : ghLogin ? `Signed in to the GitHub CLI as <b>${esc(ghLogin)}</b>` : '<span class="pill bad">GitHub CLI not signed in. Run <code>gh auth login</code> in Terminal.</span>'}</div>
        <div class="row muted">Check for new commits every <input id="s-poll" value="${esc(s.pollSeconds)}" size="4" /> seconds</div>
      </div>`;

    root.querySelectorAll('input[data-key]').forEach((el) => el.addEventListener('change', () => factory.setSetting(el.dataset.key, el.checked)));
    root.querySelector('#perm-open')?.addEventListener('click', () => factory.invoke('feedback:screen-settings'));
    root.querySelector('#perm-restart')?.addEventListener('click', () => factory.invoke('feedback:relaunch'));
    root.querySelector('#s-parallel').addEventListener('change', (e) => factory.setSetting('parallelTickets', Number(e.target.value)));
    root.querySelector('#s-fast').addEventListener('change', (e) => factory.setSetting('fastModel', e.target.value.trim()));
    root.querySelector('#s-engine').addEventListener('change', (e) => factory.setSetting('defaultEngine', e.target.value));
    root.querySelector('#s-engines-refresh').addEventListener('click', loadEngines);
    root.querySelectorAll('[data-app-engine]').forEach((el) => el.addEventListener('change', () => factory.updateApp(el.dataset.appEngine, { engine: el.value || null })));
    root.querySelectorAll('[data-rm]').forEach((b) => b.addEventListener('click', async () => {
      const next = custom.filter((_, i) => i !== Number(b.dataset.rm));
      await factory.setSetting('customEngines', next);
      loadEngines();
    }));
    root.querySelector('#c-add').addEventListener('click', async () => {
      const id = root.querySelector('#c-id').value.trim().toLowerCase().replace(/[^a-z0-9-]/g, '');
      const command = root.querySelector('#c-cmd').value.trim();
      if (!id || !command) return alert('Give the engine an id and a command.');
      if (engineList.some((e) => e.id === id)) return alert(`There is already an engine called ${id}.`);
      await factory.setSetting('customEngines', [...custom, { id, name: root.querySelector('#c-name').value.trim() || id, command }]);
      loadEngines();
    });
    const sc = root.querySelector('#s-shortcut');
    sc.addEventListener('focus', () => { sc.value = 'Press keys…'; });
    sc.addEventListener('blur', () => { sc.value = s.shortcut; });
    sc.addEventListener('keydown', (e) => {
      e.preventDefault();
      if (e.key === 'Escape') return sc.blur();
      const accel = toAccelerator(e);
      if (!accel) return;
      sc.blur();
      factory.setSetting('shortcut', accel);
    });
    root.querySelector('#s-shortcut-reset').addEventListener('click', () => factory.setSetting('shortcut', 'Control+Alt+F'));
    root.querySelector('#s-poll').addEventListener('change', (e) => factory.setSetting('pollSeconds', Number(e.target.value)));
  }

  views.settings = render;
})();
