import { SavedField } from '@/components/saved-field';
import { SettingSwitch } from '@/components/settings/setting-switch';
import { factory } from '@/lib/factory';
import { optionalPercent, wholeNumber } from '@/lib/parse';
import type { Engine, ProviderUsage, Settings } from '@/lib/types';

export function Limits({ settings, engines, providers }: { settings: Settings; engines: Engine[]; providers?: ProviderUsage }) {
  return (
    <>
      <SavedField row label="AI calls per ticket" description="Writing, planning, fixing and review all count." inputClassName="w-28" value={String(settings.ticketAttemptLimit)}
        parse={wholeNumber(1)} onSave={(next) => factory().setSetting('ticketAttemptLimit', next)} />
      <SavedField row label="Output tokens per ticket" description="0 means no limit." inputClassName="w-28" value={String(settings.ticketOutputBudget)}
        parse={wholeNumber(0)} onSave={(next) => factory().setSetting('ticketOutputBudget', next)} />
      <SettingSwitch name="conserveUsage" settings={settings} title="Conserve account capacity"
        description="Defer background calls when capacity is unknown or at the conserve threshold. Fresh quota readings or a manual capacity value can resume work." />
      <SavedField row label="Conserve threshold (%)" description="Applies in conserve mode when higher than the provider reserve." inputClassName="w-28"
        value={String(settings.conserveReservePercent)} parse={wholeNumber(0, 100)}
        onSave={(next) => factory().setSetting('conserveReservePercent', next)} />
      {[{ id: 'claude', name: 'Claude Code' }, { id: 'codex', name: 'Codex' }].map(({ id, name }) => {
        const usage = providers?.[id];
        const windows = usage?.windows || [];
        return (
          <div key={id} className="mt-4 border-t pt-3">
            <h3 className="font-medium">{name}</h3>
            <div className="py-2 text-sm text-muted-foreground">
              {id === 'claude' && !windows.length && <p>Claude Code supplies quota readings during Factory calls when available.</p>}
              {!windows.some((window) => window.fresh) && <p>Current quota unavailable. Factory uses manual capacity when set.</p>}
              {windows.map((window) => (
                <p key={`${window.name}:${window.resetsAt}`}>
                  {window.name.replaceAll('_', ' ')} · {window.remaining.toLocaleString(undefined, { maximumFractionDigits: 2 })}% left
                  {' · '}{window.fresh ? 'Read' : 'Stale reading from'} {new Date(window.at).toLocaleString()}
                  {' · '}{window.resetsAt ? `Resets ${new Date(window.resetsAt).toLocaleString()}` : 'Reset time unavailable'}
                </p>
              ))}
            </div>
            <SavedField row label="Account reserve (%)" description="Pause automatic calls at this remaining capacity." inputClassName="w-28"
              value={String(settings.providerReservePercent[id] ?? settings.usageReservePercent)}
              parse={wholeNumber(0, 100)} onSave={(next) => factory().setSetting('providerReservePercent', { ...settings.providerReservePercent, [id]: next })} />
            <SavedField row label="Rolling 24-hour output budget" inputClassName="w-28"
              description={`${(usage?.output ?? 0).toLocaleString()} reported output tokens used. Between-call guard. A call may exceed the budget. 0 disables it.`}
              value={String(settings.providerOutputBudget[id])} parse={wholeNumber(0)}
              onSave={(next) => factory().setSetting('providerOutputBudget', { ...settings.providerOutputBudget, [id]: next })} />
            <SavedField<number | ''> row label="Manual capacity left (%)" placeholder="Unknown" inputClassName="w-28"
              value={String(settings.engineRemainingPercent[id] ?? '')} parse={optionalPercent}
              onSave={(next) => factory().setSetting('engineRemainingPercent', { ...settings.engineRemainingPercent, [id]: next })} />
          </div>
        );
      })}
      {engines.filter((engine) => !['claude', 'codex'].includes(engine.id)).map((engine) => (
        <SavedField<number | ''> key={engine.id} row label={`${engine.name} manual capacity left (%)`} placeholder="Unknown" inputClassName="w-28"
          value={String(settings.engineRemainingPercent[engine.id] ?? '')} parse={optionalPercent}
          onSave={(next) => factory().setSetting('engineRemainingPercent', { ...settings.engineRemainingPercent, [engine.id]: next })} />
      ))}
    </>
  );
}
