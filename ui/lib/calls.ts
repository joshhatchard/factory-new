// One in-flight call per key, so a button stays disabled and never fires twice,
// even if its panel is closed and opened again meanwhile.
import { useSyncExternalStore } from 'react';
import { toast } from 'sonner';

const running = new Set<string>();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export function errorText(err: unknown): string {
  return String(err instanceof Error ? err.message : err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

// The full detail behind a short error, ready to paste.
export async function copyDetails(message: string): Promise<void> {
  const details = await window.factory.invoke<string>('errors:details', message).catch(() => message);
  await navigator.clipboard.writeText(details || message);
}

export function toastError(message: string) {
  toast.error(message, { action: { label: 'Copy details', onClick: () => void copyDetails(message) } });
}

export async function once<T>(key: string, call: () => Promise<T>): Promise<T | undefined> {
  if (running.has(key)) return undefined;
  running.add(key);
  emit();
  try {
    return await call();
  } finally {
    running.delete(key);
    emit();
  }
}

// Runs a call and shows any rejection as a toast.
export function useCall(key: string) {
  const busy = useSyncExternalStore(subscribe, () => running.has(key));
  const run = (call: () => Promise<unknown>) =>
    once(key, call).catch((err) => toastError(errorText(err)));
  return [busy, run] as const;
}
