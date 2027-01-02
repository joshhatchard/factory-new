// The feedback shortcut and the screen recording permission.
import { CopyDetails } from '@/components/copy-details';
import { useState, type KeyboardEvent } from 'react';
import { CallButton } from '@/components/call-button';
import { SettingRow } from '@/components/setting-row';
import { Button } from '@/components/ui/button';
import { toAccelerator } from '@/lib/accelerator';
import { useCall } from '@/lib/calls';
import { factory, usePrettyShortcut } from '@/lib/factory';
import type { FactoryState } from '@/lib/types';

const DEFAULT_SHORTCUT = 'Control+Alt+F';

const PERMISSION: Record<string, string> = {
  granted: 'Allowed. Screenshots work.',
  'not-determined': 'Not asked yet. macOS asks the first time you take a feedback screenshot.',
};

function Shortcut({ shortcut, error }: { shortcut: string; error?: string | null }) {
  const [recording, setRecording] = useState(false);
  const [busy, run] = useCall('setting:shortcut');
  const current = usePrettyShortcut(shortcut);
  const original = usePrettyShortcut(DEFAULT_SHORTCUT);
  const save = (next: string) => run(() => factory().setSetting('shortcut', next));

  function record(e: KeyboardEvent) {
    // Tab still moves on, so the recorder never traps the keyboard.
    if (!recording || e.key === 'Tab') return;
    e.preventDefault();
    if (e.key === 'Escape') return setRecording(false);
    const next = toAccelerator(e);
    if (!next) return;
    setRecording(false);
    save(next);
  }

  return (
    <>
      <SettingRow title="Feedback shortcut" description="Choose Change, then press the keys. Use ⌘, ⌃ or ⌥ with a letter or number.">
        <div className="flex shrink-0 flex-wrap justify-end gap-2">
          <Button variant="outline" size="sm" className="min-w-32 font-mono" disabled={busy} aria-label={recording ? 'Press the new shortcut' : `Change shortcut, now ${current}`}
            onClick={() => setRecording(true)} onBlur={() => setRecording(false)} onKeyDown={record}>
            {recording ? 'Press keys…' : `Change ${current}`}
          </Button>
          <Button variant="ghost" size="sm" disabled={busy || shortcut === DEFAULT_SHORTCUT} onClick={() => save(DEFAULT_SHORTCUT)}>Reset to {original}</Button>
        </div>
      </SettingRow>
      {error && <p role="alert" className="text-xs text-failed">{error}<CopyDetails message={error} /></p>}
      <p className="text-xs text-muted-foreground">Give feedback is also in the menu bar.</p>
    </>
  );
}

export function FeedbackSettings({ state }: { state: FactoryState }) {
  const granted = state.screenPermission === 'granted';
  return (
    <>
      <Shortcut shortcut={state.settings.shortcut} error={state.shortcutError} />
      {state.isMac && (
        <SettingRow
          title="Screen recording"
          description={PERMISSION[state.screenPermission || ''] || 'Not allowed. Turn Factory on in System Settings, then restart it. Feedback still works without screenshots.'}
        >
          {!granted && (
            <div className="flex shrink-0 flex-wrap justify-end gap-2">
              <CallButton variant="outline" callKey="screen-settings" call={() => factory().invoke('feedback:screen-settings')}>Open System Settings</CallButton>
              <CallButton variant="outline" callKey="relaunch" call={() => factory().invoke('feedback:relaunch')}>Restart Factory</CallButton>
            </div>
          )}
        </SettingRow>
      )}
    </>
  );
}
