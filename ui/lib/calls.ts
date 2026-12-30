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
    once(key, call).catch((err) => void toast.error(errorText(err)));
  return [busy, run] as const;
}
