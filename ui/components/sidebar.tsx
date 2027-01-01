import { Activity, Box, ChevronDown, Ellipsis, ListTodo, Plus, Settings as SettingsIcon } from 'lucide-react';
import { CallButton } from '@/components/call-button';
import { Logo } from '@/components/logo';
import { ProviderQuota } from '@/components/provider-quota';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Kbd } from '@/components/ui/kbd';
import { Label } from '@/components/ui/label';
import { Separator } from '@/components/ui/separator';
import { Switch } from '@/components/ui/switch';
import { groupApps, ticketWorkStatus } from '@/lib/app-switcher';
import { useCall } from '@/lib/calls';
import { factory, usePrettyShortcut } from '@/lib/factory';
import { clockTime, needsYouCount } from '@/lib/ticket-view';
import type { AppInfo, Engine, FactoryState } from '@/lib/types';
import { cn } from '@/lib/utils';

import type { Tab } from '@/lib/factory-health';

const TABS = [
  { id: 'tickets', label: 'Tickets', icon: ListTodo },
  { id: 'app', label: 'App', icon: Box },
  { id: 'settings', label: 'Settings', icon: SettingsIcon },
] as const;

const DOT: Record<AppInfo['status'], string> = { running: 'bg-done', crashed: 'bg-failed', stopped: 'bg-subtle' };
const ITEM = 'w-full justify-start gap-2 font-normal';
const SECTION_TITLE = 'px-2 py-1 text-xs font-medium text-muted-foreground';

function SettingSwitch({ name, label, checked }: { name: 'autoApprove' | 'autoMerge' | 'fixerPaused'; label: string; checked: boolean }) {
  const [busy, run] = useCall(`setting:${name}`);
  return (
    <Label className="flex h-7 items-center justify-between px-2 font-normal">
      {label}
      <Switch size="sm" checked={checked} disabled={busy} onCheckedChange={(next) => run(() => factory().setSetting(name, next))} />
    </Label>
  );
}

export function Sidebar({ state, engines, appId, tab, onSelectApp, onAddApp, onTab, onOpenUsageLimits }: {
  state: FactoryState;
  engines: Engine[];
  appId: string | null;
  tab: Tab;
  onSelectApp: (id: string) => void;
  onAddApp: () => Promise<unknown>;
  onTab: (tab: Tab) => void;
  onOpenUsageLimits: () => void;
}) {
  const { settings } = state;
  const shortcut = usePrettyShortcut(settings.shortcut);
  const { factoryApps, otherApps } = groupApps(state.apps);
  const factoryApp = factoryApps.find((app) => app.id === appId) || factoryApps[0];

  const renderApp = (app?: AppInfo, className?: string) => {
    const count = app ? needsYouCount(state, app.id) : 0;
    const isFactory = !app || app.isFactory;
    const selected = app ? app.id === appId : tab === 'factory';
    const status = isFactory ? 'running' : app.status;
    return (
      <Button
        key={app?.id}
        variant="ghost"
        size="sm"
        aria-current={selected || undefined}
        title={app ? app.repo || 'No GitHub repo' : undefined}
        className={cn(ITEM, 'shrink-0', isFactory && 'h-auto py-1.5', selected && 'bg-sidebar-accent text-sidebar-accent-foreground', className)}
        onClick={() => app ? onSelectApp(app.id) : onTab('factory')}
      >
        <span className={cn('size-2 shrink-0 rounded-full', DOT[status])} />
        {!isFactory && <span className="sr-only">{status}</span>}
        <span className="min-w-0 flex-1 text-left">
          <span className="block truncate">{app?.name ?? 'Factory'}</span>
          {isFactory && <span className="block text-xs text-muted-foreground">Running · Tickets {ticketWorkStatus(state).toLowerCase()}</span>}
        </span>
        {count > 0 && <span className="text-xs text-attention" aria-label={`${count} need you`}>{count}</span>}
      </Button>
    );
  };

  return (
    <nav aria-label="Factory" className="flex w-[220px] shrink-0 flex-col gap-2 border-r bg-sidebar px-2 pb-2 text-sidebar-foreground">
      {/* On a Mac the logo sits beside the traffic lights. */}
      <div className={cn('drag flex h-10 shrink-0 items-center gap-1.5 font-medium', state.isMac ? 'pl-[70px]' : 'pl-2')}>
        <Logo className="size-4" />Factory
      </div>
      <div className="flex min-h-9 flex-col gap-2 overflow-y-auto">
        <section aria-labelledby="factory-section" className="flex flex-col gap-px">
          <h2 id="factory-section" className={SECTION_TITLE}>Factory</h2>
          <Button variant="ghost" size="sm" aria-current={tab === 'health' ? 'page' : undefined}
            className={cn(ITEM, tab === 'health' && 'bg-sidebar-accent text-sidebar-accent-foreground')} onClick={() => onTab('health')}>
            <Activity />Factory Health
          </Button>
          <div className="flex items-center">
            {renderApp(factoryApp, 'min-w-0 flex-1')}
            {factoryApps.length > 1 && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon-sm" aria-label="Choose Factory checkout"><ChevronDown /></Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-64">
                  <DropdownMenuRadioGroup value={appId ?? ''} onValueChange={onSelectApp}>
                    {factoryApps.map((app) => (
                      <DropdownMenuRadioItem key={app.id} value={app.id} textValue={app.name}>
                        <span className="min-w-0">
                          <span className="block break-words">{app.name}</span>
                          <span className="block break-all text-xs text-muted-foreground">{app.path}</span>
                        </span>
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        </section>
        <section aria-labelledby="apps-section" className="flex flex-col gap-px">
          <h2 id="apps-section" className={SECTION_TITLE}>Apps</h2>
          {otherApps.map((app) => renderApp(app))}
          <CallButton variant="ghost" callKey="add-app" call={onAddApp} className={cn(ITEM, 'shrink-0 text-muted-foreground')}>
            <Plus />Add app
          </CallButton>
        </section>
      </div>
      <Separator />
      <div className="flex shrink-0 flex-col gap-px">
        {TABS.map(({ id, label, icon: Icon }) => (
          <Button
            key={id}
            variant="ghost"
            size="sm"
            aria-current={id === tab ? 'page' : undefined}
            className={cn(ITEM, id === tab && 'bg-sidebar-accent text-sidebar-accent-foreground')}
            onClick={() => onTab(id)}
          >
            <Icon />{label}
          </Button>
        ))}
      </div>
      <div className="flex-1" />
      <Separator />
      <ul aria-label="Engines" className="flex max-h-24 flex-col overflow-y-auto px-2 text-xs">
        {engines.filter((e) => e.installed).map((e) => {
          const until = state.fixer?.cooldowns[e.id];
          return (
            <li key={e.id} className="flex justify-between gap-2 py-0.5">
              <span className="truncate">{e.name}</span>
              <span className={cn('shrink-0', until ? 'text-attention' : 'text-muted-foreground')}>{until ? `Resets ${clockTime(until)}` : 'Ready'}</span>
            </li>
          );
        })}
      </ul>
      <ProviderQuota providers={state.fixer?.providers} onOpen={onOpenUsageLimits} />
      <div>
        <SettingSwitch name="autoApprove" label="Auto-approve" checked={settings.autoApprove} />
        <SettingSwitch name="autoMerge" label="Auto-merge" checked={settings.autoMerge} />
        <SettingSwitch name="fixerPaused" label="Pause fixing" checked={settings.fixerPaused} />
      </div>
      <div className="flex gap-1">
        <CallButton callKey="feedback" call={() => factory().invoke('feedback:start')} className="min-w-0 flex-1">
          Give feedback
          {shortcut && !state.shortcutError && <Kbd className="bg-black/20 text-primary-foreground">{shortcut}</Kbd>}
        </CallButton>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label="More"><Ellipsis /></Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" className="w-52">
            <DropdownMenuItem className="flex-col items-start gap-0" onSelect={() => factory().quit()}>
              Quit Factory
              <span className="text-xs text-muted-foreground">Also stops the apps Factory is running.</span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </nav>
  );
}
