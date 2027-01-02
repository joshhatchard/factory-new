import { CopyDetails } from '@/components/copy-details';
import { useEffect, useState } from 'react';
import { SavedField } from '@/components/saved-field';
import { SettingRow } from '@/components/setting-row';
import { SettingSwitch } from '@/components/settings/setting-switch';
import { updateStatusText } from '@/lib/app-switcher';
import { factory } from '@/lib/factory';
import { wholeNumber } from '@/lib/parse';
import type { FactoryState } from '@/lib/types';

// undefined while checking, null when signed out.
function useGithubLogin() {
  const [login, setLogin] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    factory().invoke<{ login: string | null }>('engines:gh').then((r) => setLogin(r.login || null), () => setLogin(null));
  }, []);
  return login;
}

export function General({ state }: { state: FactoryState }) {
  const { settings } = state;
  const login = useGithubLogin();
  return (
    <>
      {state.isMac && <SettingSwitch settings={settings} name="showInDock" title="Show in Dock" description="Adds Factory to the Dock as well as the menu bar." />}
      {state.canOpenAtLogin && <SettingSwitch settings={settings} name="openAtLogin" title="Open at login" description="Starts Factory when you log in to your Mac." />}
      {state.updater?.available && <SettingSwitch settings={settings} name="selfUpdate" title="Automatically update Factory" description={state.updater.mode === 'release'
        ? 'Install verified Factory releases after Factory jobs finish.'
        : 'Install locally signed updates from canonical main after CI passes and Factory jobs finish.'} />}
      {state.updater && <SettingRow title="Factory update status" description={state.updater.revision
        ? state.updater.mode === 'release' ? `Version ${state.updater.revision}` : `Revision ${state.updater.revision.slice(0, 12)}`
        : undefined}>
        <span role="status" className={state.updater.error ? 'text-xs text-failed' : 'text-xs text-muted-foreground'}>
          {updateStatusText(state.updater)}{state.updater.error && <CopyDetails message={state.updater.message} />}
        </span>
      </SettingRow>}
      <SettingRow title="GitHub" description={login === null ? 'Run gh auth login in Terminal, then reopen Settings.' : 'Used through the GitHub CLI.'}>
        <span className={login === null ? 'text-xs text-failed' : 'text-xs text-muted-foreground'}>
          {login === undefined ? 'Checking…' : login ? `Signed in as ${login}` : 'Not signed in'}
          {login === null && <CopyDetails message="GitHub CLI is not signed in" />}
        </span>
      </SettingRow>
      <SavedField row label="Check for new commits (seconds)" description="15 or more." inputClassName="w-28" value={String(settings.pollSeconds)}
        parse={wholeNumber(15)} onSave={(next) => factory().setSetting('pollSeconds', next)} />
    </>
  );
}
