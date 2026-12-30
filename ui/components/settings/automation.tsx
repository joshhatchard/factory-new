import { SavedField } from '@/components/saved-field';
import { factory } from '@/lib/factory';
import { wholeNumber } from '@/lib/parse';
import { SettingSwitch } from '@/components/settings/setting-switch';
import type { Settings } from '@/lib/types';

export function Automation({ settings }: { settings: Settings }) {
  return (
    <>
      <SettingSwitch settings={settings} name="autoApprove" title="Auto-approve tickets" description="On: work starts as soon as you send feedback. Off: the ticket waits for you to approve it." />
      <SettingSwitch settings={settings} name="autoMerge" title="Auto-merge fixes" description="On: a fix merges when its checks pass and your app restarts. Off: you merge it on GitHub." />
      <SettingSwitch settings={settings} name="fixerPaused" title="Pause fixing" description="Engines stop picking up tickets. You can still file them." />
      <SettingSwitch settings={settings} name="requireDiffReview" title="Review changes before auto-merge" description="The exact change is reviewed before it merges. High-risk files also need your approval." />
      <SavedField row label="Follow-up issues per 24 hours" description="Factory posts remaining findings on the PR." inputClassName="w-28"
        value={String(settings.followUpDailyLimit)} parse={wholeNumber(0)}
        onSave={(next) => factory().setSetting('followUpDailyLimit', next)} />
    </>
  );
}
