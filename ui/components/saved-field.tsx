// A text field that saves on blur or Enter. While someone is typing it shows
// their text, so a state broadcast never overwrites it.
import { CopyDetails } from '@/components/copy-details';
import { useEffect, useId, useRef, useState } from 'react';
import { toast } from 'sonner';
import { SettingRow } from '@/components/setting-row';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { errorText, toastError } from '@/lib/calls';
import { text, type Parsed } from '@/lib/parse';
import { cn } from '@/lib/utils';

export function SavedField<T extends string | number = string>({ label, description, value, onSave, parse, row, placeholder, className, inputClassName }: {
  label: string;
  description?: string;
  value: string;
  onSave: (next: T) => Promise<unknown>;
  parse?: (raw: string) => Parsed<T>;
  row?: boolean;
  placeholder?: string;
  className?: string;
  inputClassName?: string;
}) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const [status, setStatus] = useState<{ text: string; bad?: boolean } | null>(null);
  const saving = useRef<string | null>(null);

  useEffect(() => {
    if (!status || status.bad) return;
    const timer = setTimeout(() => setStatus(null), 2000);
    return () => clearTimeout(timer);
  }, [status]);

  async function commit() {
    if (draft === null || saving.current === draft) return;
    const parsed = (parse || (text as unknown as (raw: string) => Parsed<T>))(draft);
    if ('error' in parsed) {
      setDraft(null);
      return setStatus({ text: `${parsed.error} Kept the old value.`, bad: true });
    }
    if (String(parsed.value) === value) return setDraft(null);
    saving.current = draft;
    try {
      await onSave(parsed.value);
      // Keep anything typed while the save was running.
      setDraft((now) => (now === draft ? null : now));
      setStatus({ text: 'Saved' });
    } catch (err) {
      toastError(errorText(err));
    } finally {
      saving.current = null;
    }
  }

  const input = (
    <Input
      id={id}
      className={inputClassName}
      placeholder={placeholder}
      spellCheck={false}
      value={draft ?? value}
      onChange={(e) => {
        setDraft(e.target.value);
        setStatus(null);
      }}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit();
        if (e.key === 'Escape' && draft !== null) {
          e.preventDefault();
          setDraft(null);
        }
      }}
    />
  );
  const note = (
    <span role="status" className={cn('text-xs', status?.bad ? 'text-failed' : 'text-muted-foreground')}>{status?.text}{status?.bad && <CopyDetails message={status.text} />}</span>
  );

  if (row) {
    return (
      <div className={className}>
        <SettingRow id={id} title={label} description={description}>
          <div className="flex shrink-0 items-center gap-2">
            {!status?.bad && note}
            {input}
          </div>
        </SettingRow>
        {status?.bad && note}
      </div>
    );
  }
  return (
    <Field className={cn('min-w-0 gap-1', className)}>
      <div className="flex items-baseline justify-between gap-2">
        <FieldLabel htmlFor={id} className="text-xs text-muted-foreground">{label}</FieldLabel>
        {note}
      </div>
      {input}
    </Field>
  );
}
