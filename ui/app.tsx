import { useEffect, useState } from 'react';
import { CallButton } from '@/components/call-button';
import { Sidebar, type Tab } from '@/components/sidebar';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { Toaster } from '@/components/ui/sonner';
import { TooltipProvider } from '@/components/ui/tooltip';
import { factory, useEngines, useFactoryState } from '@/lib/factory';
import { AppView } from '@/views/app';
import { SettingsView } from '@/views/settings';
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
  const addApp = async () => {
    const added = await factory().addApp();
    if (added) setPicked(added.id);
  };

  return (
    <TooltipProvider>
      <div className="flex h-screen overflow-hidden select-none">
        <Sidebar state={state} engines={engines} appId={app?.id || null} tab={tab} onSelectApp={setPicked} onAddApp={addApp} onTab={setTab} onOpenUsageLimits={openUsageLimits} />
        <main className="flex min-w-0 flex-1">
          {tab === 'settings' && <SettingsView state={state} engines={engines} onCheckEngines={checkEngines} usageLimitsRequest={usageLimitsRequest} />}
          {tab === 'app' && app && <AppView key={app.id} app={app} engines={engines} />}
          {/* Stays mounted so scroll, selection and typed text survive a visit elsewhere. */}
          {app && (
            <div className={tab === 'tickets' ? 'flex min-w-0 flex-1' : 'hidden'}>
              <TicketsView state={state} app={app} engines={engines} active={tab === 'tickets'} onOpenSettings={() => setTab('settings')} />
            </div>
          )}
          {!app && tab !== 'settings' && (
            <Empty className="drag">
              <EmptyHeader>
                <EmptyTitle>Add an app to get started</EmptyTitle>
                <EmptyDescription>Factory runs it and fixes the feedback you give on it.</EmptyDescription>
              </EmptyHeader>
              <EmptyContent><CallButton callKey="add-app" call={addApp}>Add app</CallButton></EmptyContent>
            </Empty>
          )}
        </main>
      </div>
      <Toaster theme="dark" />
    </TooltipProvider>
  );
}
