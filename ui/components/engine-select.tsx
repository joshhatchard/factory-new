import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import type { Engine } from '@/lib/types';

// Radix does not allow an empty value, so "default" stands in for it.
const DEFAULT = 'default';

export function EngineSelect({ value, engines, disabled, onChange, label = 'Engine' }: {
  label?: string;
  value: string | null;
  engines: Engine[];
  disabled?: boolean;
  onChange: (engineId: string) => void;
}) {
  return (
    <Select value={value || DEFAULT} disabled={disabled} onValueChange={(next) => onChange(next === DEFAULT ? '' : next)}>
      <SelectTrigger size="sm" aria-label={label}><SelectValue /></SelectTrigger>
      <SelectContent position="popper">
        <SelectItem value={DEFAULT}>Default engine</SelectItem>
        {engines.map((e) => <SelectItem key={e.id} value={e.id}>{e.name}{e.installed ? '' : ' (not found)'}</SelectItem>)}
        {value && !engines.some((e) => e.id === value) && <SelectItem value={value}>{value}</SelectItem>}
      </SelectContent>
    </Select>
  );
}
