import { useEffect, useState } from 'react';
import { Box, Ellipsis, ListTodo, Plus, Settings as SettingsIcon } from 'lucide-react';
import { CallButton } from '@/components/call-button';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Kbd } from '@/components/ui/kbd';
import { Label } from '@/components/ui/label';
import { Separator } from '@/components/ui/separator';
import { Switch } from '@/components/ui/switch';
import { useCall } from '@/lib/calls';
import { factory } from '@/lib/factory';
import { clockTime, needsYouCount } from '@/lib/ticket-view';
import type { AppInfo, Engine, FactoryState } from '@/lib/types';
import { cn } from '@/lib/utils';

export type Tab = 'tickets' | 'app' | 'settings';

const TABS = [
  { id: 'tickets', label: 'Tickets', icon: ListTodo },
  { id: 'app', label: 'App', icon: Box },
  { id: 'settings', label: 'Settings', icon: SettingsIcon },
] as const;

const DOT: Record<AppInfo['status'], string> = { running: 'bg-done', crashed: 'bg-failed', stopped: 'bg-subtle' };
const ITEM = 'w-full justify-start gap-2 font-normal';

function SettingSwitch({ name, label, checked }: { name: 'autoApprove' | 'autoMerge' | 'fixerPaused'; label: string; checked: boolean }) {
  const [busy, run] = useCall(`setting:${name}`);
  return (
    <Label className="flex h-7 items-center justify-between px-2 font-normal">
      {label}
      <Switch size="sm" checked={checked} disabled={busy} onCheckedChange={(next) => run(() => factory().setSetting(name, next))} />
    </Label>
  );
}

function usePrettyShortcut(accelerator: string) {
  const [pretty, setPretty] = useState('');
  useEffect(() => {
    factory().invoke<string>('feedback:pretty', accelerator).then(setPretty, () => setPretty(''));
  }, [accelerator]);
  return pretty;
}

export function Sidebar({ state, engines, appId, tab, onSelectApp, onAddApp, onTab }: {
  state: FactoryState;
  engines: Engine[];
  appId: string | null;
  tab: Tab;
  onSelectApp: (id: string) => void;
  onAddApp: () => Promise<unknown>;
  onTab: (tab: Tab) => void;
}) {
  const { settings } = state;
  const shortcut = usePrettyShortcut(settings.shortcut);

  return (
    <nav aria-label="Factory" className="flex w-[220px] shrink-0 flex-col gap-2 border-r bg-sidebar px-2 pb-2 text-sidebar-foreground">
      {/* Room for the macOS traffic lights. */}
      <div className={cn('drag shrink-0', state.isMac ? 'h-10' : 'h-0')} />
      <div className="flex min-h-9 flex-1 flex-col gap-px overflow-y-auto">
        {state.apps.map((app) => {
          const count = needsYouCount(state, app.id);
          return (
            <Button
              key={app.id}
              variant="ghost"
              size="sm"
              aria-current={app.id === appId || undefined}
              title={app.repo || 'No GitHub repo'}
              className={cn(ITEM, 'shrink-0', app.id === appId && 'bg-sidebar-accent text-sidebar-accent-foreground')}
              onClick={() => onSelectApp(app.id)}
            >
              <span className={cn('size-2 shrink-0 rounded-full', DOT[app.status])} />
              <span className="sr-only">{app.status}</span>
              <span className="min-w-0 flex-1 truncate text-left">{app.name}</span>
              {count > 0 && <span className="text-xs text-attention" aria-label={`${count} need you`}>{count}</span>}
            </Button>
          );
        })}
        <CallButton variant="ghost" callKey="add-app" call={onAddApp} className={cn(ITEM, 'shrink-0 text-muted-foreground')}>
          <Plus />Add app
        </CallButton>
      </div>
      <Separator />
      <div className="flex flex-col gap-px">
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
      <div>
        <SettingSwitch name="autoApprove" label="Auto-approve" checked={settings.autoApprove} />
        <SettingSwitch name="autoMerge" label="Auto-merge" checked={settings.autoMerge} />
        <SettingSwitch name="fixerPaused" label="Pause fixing" checked={settings.fixerPaused} />
      </div>
      <div className="flex gap-1">
        <CallButton callKey="feedback" call={() => factory().invoke('feedback:start')} className="min-w-0 flex-1">
          Give feedback
          {shortcut && !state.shortcutError && <Kbd className="bg-primary-foreground/15 text-primary-foreground">{shortcut}</Kbd>}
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
