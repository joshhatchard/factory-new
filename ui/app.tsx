import { useEffect, useState } from 'react';
import { Sidebar, type Tab } from '@/components/sidebar';
import { Toaster } from '@/components/ui/sonner';
import { TooltipProvider } from '@/components/ui/tooltip';
import { factory, useEngines, useFactoryState } from '@/lib/factory';
import { AppView, FactoryView } from '@/views/app';
import { SettingsView } from '@/views/settings';
import { SetupView, type SetupEngine } from '@/views/setup';
import { TicketsView } from '@/views/tickets';

// The main process names tabs "apps", "tickets" or "settings".
function tabFrom(name: string): Tab {
  const id = name.replace(/^#/, '').replace(/^view=/, '');
  return id === 'apps' || id === 'app' ? 'app' : id === 'settings' ? 'settings' : 'tickets';
}

export function App() {
  const state = useFactoryState();
  const [engines, checkEngines] = useEngines(state?.settings.customEngines);
  const [{ tab, usageLimitsRequest }, setNavigation] = useState(() => ({ tab: tabFrom(location.hash), usageLimitsRequest: 0 }));
  const [picked, setPicked] = useState<string | null>(null);
  useEffect(() => factory().on<string>('tab', (name) => setNavigation({ tab: tabFrom(name), usageLimitsRequest: 0 })), []);
  const hasState = !!state;
  useEffect(() => { if (hasState) factory().rendered?.(); }, [hasState]);
  const setTab = (next: Tab) => setNavigation({ tab: next, usageLimitsRequest: 0 });
  const openUsageLimits = () => setNavigation((current) => ({ tab: 'settings', usageLimitsRequest: current.usageLimitsRequest + 1 }));

  if (!state) return null;
  const app = state.apps.find((a) => a.id === picked) || state.apps.find((a) => a.id === state.selectedAppId) || state.apps[0];
  // Hold on to the app on screen, so starting another one from the menu bar
  // does not switch away from something half typed.
  if (app && app.id !== picked) setPicked(app.id);
  const selectApp = (id: string) => {
    setPicked(id);
    if (tab === 'factory') setTab('app');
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
        <Sidebar state={state} engines={engines} appId={tab === 'factory' ? null : app?.id ?? null} tab={tab} onSelectApp={selectApp} onAddApp={async () => { if (app) await addApp(); else setTab('app'); }} onTab={setTab} onOpenUsageLimits={openUsageLimits} />
        <main className="flex min-w-0 flex-1">
          {tab === 'settings' && <SettingsView state={state} engines={engines} onCheckEngines={checkEngines} usageLimitsRequest={usageLimitsRequest} />}
          {tab === 'factory' && <FactoryView state={state} />}
          {tab === 'app' && app && <AppView key={app.id} app={app} engines={engines} state={state} />}
          {/* Stays mounted so scroll, selection and typed text survive a visit elsewhere. */}
          {app && (
            <div className={tab === 'tickets' ? 'flex min-w-0 flex-1' : 'hidden'}>
              <TicketsView state={state} app={app} engines={engines} active={tab === 'tickets'} onOpenSettings={() => setTab('settings')} />
            </div>
          )}
          {!app && (tab === 'app' || tab === 'tickets') && <SetupView onAddApp={addApp} />}
        </main>
      </div>
      <Toaster theme="dark" />
    </TooltipProvider>
  );
}
