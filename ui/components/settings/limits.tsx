import { SavedField } from '@/components/saved-field';
import { factory } from '@/lib/factory';
import { optionalPercent, wholeNumber } from '@/lib/parse';
import type { Engine, Settings } from '@/lib/types';

export function Limits({ settings, engines }: { settings: Settings; engines: Engine[] }) {
  return (
    <>
      <SavedField row label="AI calls per ticket" description="Writing, planning, fixing and review all count." inputClassName="w-28" value={String(settings.ticketAttemptLimit)}
        parse={wholeNumber(1)} onSave={(next) => factory().setSetting('ticketAttemptLimit', next)} />
      <SavedField row label="Output tokens per ticket" description="0 means no limit." inputClassName="w-28" value={String(settings.ticketOutputBudget)}
        parse={wholeNumber(0)} onSave={(next) => factory().setSetting('ticketOutputBudget', next)} />
      <SavedField row label="Reserve to keep (%)" description="Factory stops using an engine when its remaining capacity reaches this." inputClassName="w-28" value={String(settings.usageReservePercent)}
        parse={wholeNumber(0, 100)} onSave={(next) => factory().setSetting('usageReservePercent', next)} />
      <p className="pt-3 text-xs text-muted-foreground">You can type how much of each plan is left. Leave it blank if you do not know.</p>
      {engines.map((engine) => (
        <SavedField<number | ''> key={engine.id} row label={`${engine.name} capacity left (%)`} placeholder="Unknown" inputClassName="w-28"
          value={String(settings.engineRemainingPercent[engine.id] ?? '')} parse={optionalPercent}
          onSave={(next) => factory().setSetting('engineRemainingPercent', { ...settings.engineRemainingPercent, [engine.id]: next })} />
      ))}
    </>
  );
}
