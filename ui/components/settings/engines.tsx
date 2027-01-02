// Which coding engine does the work, and any you have added yourself.
import { CopyDetails } from '@/components/copy-details';
import { useId, useState, type FormEvent } from 'react';
import { CallButton } from '@/components/call-button';
import { EngineSelect } from '@/components/engine-select';
import { SettingRow } from '@/components/setting-row';
import { SettingSwitch } from '@/components/settings/setting-switch';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { useCall } from '@/lib/calls';
import { factory } from '@/lib/factory';
import type { AppInfo, Engine, Settings } from '@/lib/types';

const EMPTY = { id: '', name: '', command: '' };

function CustomEngines({ settings, engines }: { settings: Settings; engines: Engine[] }) {
  const custom = settings.customEngines;
  const [form, setForm] = useState(EMPTY);
  const [problem, setProblem] = useState('');
  const [busy, run] = useCall('setting:customEngines');

  function add(event: FormEvent) {
    event.preventDefault();
    const id = form.id.trim().toLowerCase().replace(/[^a-z0-9-]/g, '');
    const command = form.command.trim();
    if (!id || !command) return setProblem('Give the engine an id and a command.');
    if (engines.some((e) => e.id === id) || custom.some((c) => c.id === id)) return setProblem(`There is already an engine called ${id}.`);
    setProblem('');
    const sent = form;
    run(async () => {
      await factory().setSetting('customEngines', [...custom, { id, name: form.name.trim() || id, command }]);
      setForm((now) => (now === sent ? EMPTY : now));
    });
  }

  const field = (key: keyof typeof EMPTY, label: string, placeholder: string, className: string) => (
    <Input aria-label={label} placeholder={placeholder} spellCheck={false} className={className} value={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value })} />
  );

  return (
    <div className="flex flex-col gap-2 py-2">
      <h3 className="font-medium">Custom engines</h3>
      <p className="text-xs break-words text-muted-foreground">
        A shell command. It gets the prompt on stdin, plus FACTORY_MODE, FACTORY_PROMPT_FILE, FACTORY_SCREENSHOT and FACTORY_OUTPUT_FILE.
      </p>
      {custom.map((engine) => (
        <div key={engine.id} className="flex min-h-9 items-center gap-3 border-b">
          <code className="shrink-0 font-mono text-xs">{engine.id}</code>
          <span className="max-w-32 shrink-0 truncate">{engine.name}</span>
          <code className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground" title={engine.command}>{engine.command}</code>
          <Button
            variant="ghost"
            size="sm"
            className="text-failed"
            disabled={busy}
            aria-label={`Remove ${engine.id}`}
            onClick={() => run(() => factory().setSetting('customEngines', custom.filter((c) => c.id !== engine.id)))}
          >
            Remove
          </Button>
        </div>
      ))}
      <form className="flex flex-wrap gap-2" onSubmit={add}>
        {field('id', 'Engine id', 'id', 'w-36 font-mono')}
        {field('name', 'Engine name', 'Name', 'min-w-32 flex-1')}
        {field('command', 'Engine command', 'Command, e.g. opencode run', 'min-w-72 flex-1 font-mono')}
        <Button type="submit" variant="outline" disabled={busy}>{busy && <Spinner />}Add engine</Button>
      </form>
      {problem && <p role="alert" className="text-xs text-failed">{problem}<CopyDetails message={problem} /></p>}
    </div>
  );
}

function AppEngine({ app, engines }: { app: AppInfo; engines: Engine[] }) {
  const [busy, run] = useCall(`app:${app.id}`);
  return (
    <SettingRow title={app.name} description="Engine for this app">
      <EngineSelect
        label={`Engine for ${app.name}`}
        value={app.engine}
        engines={engines}
        disabled={busy}
        onChange={(engine) => run(() => factory().updateApp(app.id, { engine: engine || null }))}
      />
    </SettingRow>
  );
}

export function EngineSettings({ settings, apps, engines, onCheckAgain }: {
  settings: Settings;
  apps: AppInfo[];
  engines: Engine[];
  onCheckAgain: () => Promise<unknown>;
}) {
  const id = useId();
  const [busy, run] = useCall('setting:defaultEngine');
  const listed = engines.some((e) => e.id === settings.defaultEngine);
  return (
    <>
      <SettingRow id={id} title="Default engine" description="Runs on this Mac with your own login. Each app and ticket can pick another.">
        <Select value={settings.defaultEngine} disabled={busy} onValueChange={(next) => run(() => factory().setSetting('defaultEngine', next))}>
          <SelectTrigger id={id} size="sm"><SelectValue /></SelectTrigger>
          <SelectContent position="popper">
            {engines.map((e) => <SelectItem key={e.id} value={e.id}>{e.name}{e.installed ? '' : ' (not found)'}</SelectItem>)}
            {!listed && <SelectItem value={settings.defaultEngine}>{settings.defaultEngine}</SelectItem>}
          </SelectContent>
        </Select>
      </SettingRow>
      <SettingRow title="Installed engines" description={engines.map((e) => `${e.name}: ${e.installed ? 'installed' : 'not found'}`).join('. ') || 'Checking'}>
        <CallButton variant="outline" callKey="engines:check" call={onCheckAgain}>Check again</CallButton>
      </SettingRow>
      {apps.map((app) => <AppEngine key={app.id} app={app} engines={engines} />)}
      <SettingSwitch settings={settings} name="allowAlternateEngine" title="Allow another engine" description="Factory may use a different engine when yours is not available. It never overrides a choice you made for an app or ticket." />
      <CustomEngines settings={settings} engines={engines} />
    </>
  );
}
