import type { ComponentProps } from 'react';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { useCall } from '@/lib/calls';

type Props = Omit<ComponentProps<typeof Button>, 'onClick'> & { callKey: string; call: () => Promise<unknown> };

export function CallButton({ callKey, call, children, disabled, size = 'sm', ...props }: Props) {
  const [busy, run] = useCall(callKey);
  return (
    <Button size={size} {...props} disabled={busy || disabled} onClick={() => run(call)}>
      {busy && <Spinner />}
      {children}
    </Button>
  );
}
