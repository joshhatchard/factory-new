import { useEffect, useState } from 'react';
import { Sidebar } from '@/components/sidebar';
import { Toaster } from '@/components/ui/sonner';
import { TooltipProvider } from '@/components/ui/tooltip';
import { factory, useEngines, useFactoryState } from '@/lib/factory';
import { factoryRouteHash, parseFactoryRoute, type FactoryRoute, type Tab } from '@/lib/factory-health';
import { AppView, FactoryView } from '@/views/app';
import { FactoryHealthView } from '@/views/factory-health';
import { SettingsView } from '@/views/settings';
import { SetupView, type SetupEngine } from '@/views/setup';
import { TicketsView } from '@/views/tickets';

export function App() {
  const [state, refresh] = useFactoryState();
  const [engines, checkEngines] = useEngines(state?.settings.customEngines);
  const [{ route, usageLimitsRequest }, setNavigation] = useState(() => ({ route: parseFactoryRoute(location.hash), usageLimitsRequest: 0 }));
  const { tab } = route;
  const [picked, setPicked] = useState<string | null>(() => 'appId' in route ? route.appId : null);
  useEffect(() => {
    const navigateFrom = (value: string) => {
      const next = parseFactoryRoute(value);
      if ('appId' in next) setPicked(next.appId);
      setNavigation({ route: next, usageLimitsRequest: 0 });
    };
    const stop = factory().on<string>('tab', navigateFrom);
    const hashChange = () => navigateFrom(location.hash);
    window.addEventListener('hashchange', hashChange);
    return () => { stop(); window.removeEventListener('hashchange', hashChange); };
  }, []);
  const navigate = (next: FactoryRoute) => {
    if ('appId' in next) setPicked(next.appId);
    history.replaceState(null, '', factoryRouteHash(next));
    setNavigation({ route: next, usageLimitsRequest: 0 });
  };
  const hasState = !!state;
  useEffect(() => { if (hasState) factory().rendered?.(); }, [hasState]);
  const setTab = (tab: Tab) => navigate({ tab });
  const openUsageLimits = () => setNavigation((current) => ({ route: { tab: 'settings' }, usageLimitsRequest: current.usageLimitsRequest + 1 }));

  if (!state) return null;
  const app = state.apps.find((a) => a.id === picked) || state.apps.find((a) => a.id === state.selectedAppId) || state.apps[0];
  // Hold on to the app on screen, so starting another one from the menu bar
  // does not switch away from something half typed.
  if (app && app.id !== picked) setPicked(app.id);
  const selectApp = (id: string) => {
    setPicked(id);
    if (tab === 'factory' || tab === 'health') navigate({ tab: 'app', appId: id });
  };
  const addApp = async (engine?: SetupEngine) => {
    const added = await factory().addApp(engine);
    if (added) {
      setPicked(added.id);
      if (!app) setTab('app');
      if (engine) void checkEngines().catch(() => {});
    }
  };

  return (
    <TooltipProvider>
      <div className="flex h-screen overflow-hidden select-none">
        <Sidebar state={state} engines={engines} appId={(tab === 'factory' || tab === 'health') ? null : app?.id ?? null} tab={tab} onSelectApp={selectApp} onAddApp={async () => { if (app) await addApp(); else setTab('app'); }} onTab={setTab} onOpenUsageLimits={openUsageLimits} />
        <main className="flex min-w-0 flex-1">
          {tab === 'settings' && <SettingsView state={state} engines={engines} onCheckEngines={checkEngines} usageLimitsRequest={usageLimitsRequest} />}
          {tab === 'health' && <FactoryHealthView state={state} refresh={refresh} navigate={navigate} />}
          {tab === 'factory' && <FactoryView state={state} />}
          {tab === 'app' && app && <AppView key={app.id} app={app} engines={engines} state={state} />}
          {/* Stays mounted so scroll, selection and typed text survive a visit elsewhere. */}
          {app && (
            <div className={tab === 'tickets' ? 'flex min-w-0 flex-1' : 'hidden'}>
              <TicketsView state={state} app={app} engines={engines} active={tab === 'tickets'} requestedTicket={'number' in route && route.appId === app.id ? route : undefined} onOpenSettings={() => setTab('settings')} />
            </div>
          )}
          {!app && (tab === 'app' || tab === 'tickets') && <SetupView onAddApp={addApp} />}
        </main>
      </div>
      <Toaster theme="dark" />
    </TooltipProvider>
  );
}
