import { useId } from 'react';
import { SavedField } from '@/components/saved-field';
import { SettingRow } from '@/components/setting-row';
import { SettingSwitch } from '@/components/settings/setting-switch';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useCall } from '@/lib/calls';
import { factory } from '@/lib/factory';
import type { Settings } from '@/lib/types';

const EFFORTS: Settings['codexEffort'][] = ['low', 'medium', 'high', 'xhigh'];
const MODELS = [
  { key: 'fastModel', label: 'Claude model for small tickets', placeholder: 'haiku' },
  { key: 'normalModel', label: 'Claude model for normal tickets', placeholder: 'sonnet' },
  { key: 'plannerModel', label: 'Claude model for planning big tickets', placeholder: 'opus' },
  { key: 'codexFastModel', label: 'Codex model for small tickets', placeholder: 'CLI default' },
  { key: 'codexNormalModel', label: 'Codex model for normal tickets', placeholder: 'CLI default' },
  { key: 'codexPlannerModel', label: 'Codex model for planning big tickets', placeholder: 'CLI default' },
] as const;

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

export function Models({ settings }: { settings: Settings }) {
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
      <Choice settingKey="codexEffort" title="Codex reasoning effort" value={settings.codexEffort} options={EFFORTS} onSave={(next) => factory().setSetting('codexEffort', next)} />
      <SettingSwitch settings={settings} name="fullLocalChecks" title="Run slow checks on this Mac" description="Builds and screen tests. Off: GitHub runs them and Factory fixes a failure once by itself." />
    </>
  );
}
