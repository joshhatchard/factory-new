import { useId, type ReactNode } from 'react';
import { SettingRow } from '@/components/setting-row';
import { Switch } from '@/components/ui/switch';
import { useCall } from '@/lib/calls';
import { factory } from '@/lib/factory';
import type { Settings } from '@/lib/types';

type BooleanKey = { [K in keyof Settings]: Settings[K] extends boolean ? K : never }[keyof Settings];

export function SettingSwitch({ name, settings, title, description }: {
  name: BooleanKey;
  settings: Settings;
  title: string;
  description: ReactNode;
}) {
  const id = useId();
  const [busy, run] = useCall(`setting:${name}`);
  return (
    <SettingRow id={id} title={title} description={description}>
      <Switch id={id} checked={settings[name]} disabled={busy} onCheckedChange={(next) => run(() => factory().setSetting(name, next))} />
    </SettingRow>
  );
}
