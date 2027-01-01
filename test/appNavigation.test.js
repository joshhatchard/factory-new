const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const { resolve } = require('node:path');
const { compileFunction } = require('node:vm');
const { buildSync } = require('esbuild');

let loadApp, routes;
before(async () => {
  routes = await import('../ui/lib/factory-health.ts');
  const { outputFiles: [bundle] } = buildSync({
    absWorkingDir: resolve(__dirname, '..'), entryPoints: ['ui/app.tsx'],
    bundle: true, external: ['@/*', 'react', 'react/jsx-runtime'], platform: 'node', write: false,
  });
  loadApp = compileFunction(bundle.text, ['require', 'module', 'location', 'history']);
});

const apps = [{ id: 'factory', isFactory: true }, { id: 'variant' }];
function mount(hash = '', state = { apps, selectedAppId: 'variant' }) {
  const values = [];
  let index;
  const location = { hash };
  const jsx = (type, props) => ({ type, props });
  const react = {
    useEffect() {},
    useState(initial) {
      const slot = index++;
      if (!(slot in values)) values[slot] = typeof initial === 'function' ? initial() : initial;
      return [values[slot], (next) => { values[slot] = next; }];
    },
  };
  const modules = {
    react, 'react/jsx-runtime': { jsx, jsxs: jsx },
    '@/lib/factory-health': routes,
    '@/lib/factory': { useFactoryState: () => [{ settings: {}, ...state }], useEngines: () => [[]] },
  };
  const module = { exports: {} };
  loadApp((id) => modules[id] ?? new Proxy({}, { get: (_target, name) => name }), module, location, {
    replaceState(_state, _title, next) { location.hash = next; },
  });
  function find(node, type) {
    if (node?.type === type) return node.props;
    return [node?.props?.children].flat().reduce((found, child) => found ?? (child ? find(child, type) : undefined), undefined);
  }
  return {
    location,
    view(type) {
      index = 0;
      return find(module.exports.App(), type);
    },
  };
}

test('startup shows saved selection on Tickets and keeps the no-app setup fallback', () => {
  assert.equal(mount().view('TicketsView').app.id, 'variant');
  assert.equal(mount().view('TicketsView').active, true);
  assert.ok(mount('', { apps: [] }).view('SetupView'));
});

test('selecting either app from Health, Settings or App opens its ticket list', () => {
  for (const tab of ['health', 'settings', 'app']) {
    for (const { id } of apps) {
      const app = mount('#' + tab);
      app.view('Sidebar').onSelectApp(id);
      assert.equal(app.location.hash, '#tickets?app=' + id);
      const tickets = app.view('TicketsView');
      assert.equal(tickets.active, true);
      assert.equal(tickets.app.id, id);
      assert.equal(tickets.requestedTicket, undefined);
    }
  }
});

test('explicit views and valid deep links override the saved selection as appropriate', () => {
  assert.ok(mount('#health').view('FactoryHealthView'));
  assert.ok(mount('#settings').view('SettingsView'));
  assert.equal(mount('#app?app=factory').view('AppView').app.id, 'factory');
  const ticket = mount('#tickets?app=factory&ticket=7').view('TicketsView');
  assert.equal(ticket.app.id, 'factory');
  assert.equal(ticket.requestedTicket.number, 7);
  const malformed = mount('#tickets?app=factory&ticket=-1').view('TicketsView');
  assert.equal(malformed.app.id, 'variant');
  assert.equal(malformed.requestedTicket, undefined);
});

test('the Factory status view keeps other apps’ ticket lists hidden', () => {
  const app = mount('#factory', { apps: [apps[1]], selectedAppId: 'variant' });
  assert.ok(app.view('FactoryView'));
  assert.equal(app.view('TicketsView').active, false);
});
