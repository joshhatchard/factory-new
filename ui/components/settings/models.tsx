import { CopyDetails } from '@/components/copy-details';
import { useId } from 'react';
import { SavedField } from '@/components/saved-field';
import { SettingRow } from '@/components/setting-row';
import { SettingSwitch } from '@/components/settings/setting-switch';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useCall } from '@/lib/calls';
import { factory } from '@/lib/factory';
import type { CodexState, Settings } from '@/lib/types';

const EFFORTS: Settings['codexEffort'][] = ['low', 'medium', 'high', 'xhigh'];
const MODELS = [
  { key: 'fastModel', label: 'Claude model for small tickets', placeholder: 'haiku' },
  { key: 'normalModel', label: 'Claude model for normal tickets', placeholder: 'sonnet' },
  { key: 'plannerModel', label: 'Claude model for planning big tickets', placeholder: 'opus' },
] as const;
const CODEX_MODELS = [
  { key: 'codexFastModel', label: 'Codex model for small tickets' },
  { key: 'codexNormalModel', label: 'Codex model for normal tickets' },
  { key: 'codexPlannerModel', label: 'Codex model for planning big tickets' },
] as const;
const AUTO = 'auto';

function CodexModel({ settingKey, title, value, codex }: {
  settingKey: (typeof CODEX_MODELS)[number]['key'];
  title: string;
  value: string;
  codex?: CodexState;
}) {
  const id = useId();
  const [busy, run] = useCall(`setting:${settingKey}`);
  const listed = codex?.models || [];
  const missing = !!value && !!codex?.known && !listed.includes(value);
  return (
    <SettingRow id={id} title={title}
      description={missing ? <span role="alert" className="text-failed">{value} is not on your account's model list. Factory uses the best available instead.<CopyDetails message={`${value} is not on your account's model list`} /></span> : undefined}>
      <Select value={value || AUTO} disabled={busy}
        onValueChange={(next) => run(() => factory().setSetting(settingKey, next === AUTO ? '' : next))}>
        <SelectTrigger id={id} size="sm"><SelectValue /></SelectTrigger>
        <SelectContent position="popper">
          <SelectItem value={AUTO}>Auto (best available)</SelectItem>
          {listed.map((slug) => <SelectItem key={slug} value={slug}>{slug}</SelectItem>)}
          {value && !listed.includes(value) && <SelectItem value={value}>{value}{missing ? ' (not available)' : ''}</SelectItem>}
        </SelectContent>
      </Select>
    </SettingRow>
  );
}

function NewerModel({ codex }: { codex?: CodexState }) {
  const [busy, run] = useCall('setting:codexNewer');
  const newer = codex?.newer || [];
  if (!newer.length) return null;
  const targets = [...new Set(newer.map(({ to }) => to))].join(', ');
  return (
    <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-card px-3 py-2">
      <p className="text-sm">A newer model is available: {targets}</p>
      <Button variant="outline" size="sm" disabled={busy} onClick={() => run(async () => {
        // One at a time: each save rewrites the whole settings file.
        for (const { key } of newer) await factory().setSetting(key, '');
      })}>Switch to Auto</Button>
    </div>
  );
}

function Choice<T extends string>({ settingKey, title, description, value, options, onSave }: {
  settingKey: string;
  title: string;
  description?: string;
  value: T;
  options: T[];
  onSave: (next: T) => Promise<unknown>;
}) {
  const id = useId();
  const [busy, run] = useCall(`setting:${settingKey}`);
  return (
    <SettingRow id={id} title={title} description={description}>
      <Select value={value} disabled={busy} onValueChange={(next) => run(() => onSave(next as T))}>
        <SelectTrigger id={id} size="sm"><SelectValue /></SelectTrigger>
        <SelectContent position="popper">
          {options.map((option) => <SelectItem key={option} value={option}>{option}</SelectItem>)}
        </SelectContent>
      </Select>
    </SettingRow>
  );
}

export function Models({ settings, codex }: { settings: Settings; codex?: CodexState }) {
  return (
    <>
      <Choice
        settingKey="parallelTickets"
        title="Tickets worked on at once"
        value={String(settings.parallelTickets)}
        options={['1', '2', '3', '4']}
        onSave={(next) => factory().setSetting('parallelTickets', Number(next))}
      />
      {MODELS.map(({ key, label, placeholder }) => (
        <SavedField key={key} row label={label} placeholder={placeholder} inputClassName="w-36 font-mono" value={settings[key]} onSave={(next) => factory().setSetting(key, next)} />
      ))}
      <NewerModel codex={codex} />
      {CODEX_MODELS.map(({ key, label }) => <CodexModel key={key} settingKey={key} title={label} value={settings[key]} codex={codex} />)}
      <Choice settingKey="codexEffort" title="Codex reasoning effort" value={settings.codexEffort} options={EFFORTS} onSave={(next) => factory().setSetting('codexEffort', next)} />
      <SettingSwitch settings={settings} name="fullLocalChecks" title="Run slow checks on this Mac" description="Builds and screen tests. Off: GitHub runs them and Factory fixes a failure once by itself." />
    </>
  );
}
