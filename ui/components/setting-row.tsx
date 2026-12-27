// One labelled control: name and help on the left, the control on the right.
import type { ReactNode } from 'react';
import { Field, FieldContent, FieldDescription, FieldLabel } from '@/components/ui/field';

export function SettingRow({ id, title, description, children }: {
  id?: string;
  title: string;
  description?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Field orientation="horizontal" className="min-h-9 items-center justify-between gap-4 py-1.5">
      <FieldContent className="min-w-0">
        <FieldLabel htmlFor={id}>{title}</FieldLabel>
        {description && <FieldDescription className="text-xs break-words">{description}</FieldDescription>}
      </FieldContent>
      {children}
    </Field>
  );
}
