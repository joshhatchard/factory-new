// Typed access to window.factory (see src/preload.js) and the live state.
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { errorText, toastError } from './calls';
import type { AppInfo, Engine, FactoryState, LogEntry, Settings } from './types';

export interface FactoryApi {
  state(): Promise<FactoryState>;
  rendered?(): void;
  logs(appId: string): Promise<LogEntry[]>;
  addApp(engine?: 'claude' | 'codex'): Promise<AppInfo | null>;
  updateApp(appId: string, patch: Partial<AppInfo>): Promise<void>;
  removeApp(appId: string): Promise<void>;
  selectApp(appId: string): Promise<void>;
  startApp(appId: string): Promise<void>;
  stopApp(appId: string): Promise<void>;
  restartApp(appId: string): Promise<void>;
  checkApp(appId: string): Promise<unknown>;
  revealApp(appId: string): Promise<void>;
  setSetting<K extends keyof Settings>(key: K, value: Settings[K]): Promise<void>;
  openUrl(url: string): Promise<void>;
  quit(): Promise<void>;
  invoke<T = unknown>(channel: string, ...args: unknown[]): Promise<T>;
  onState(callback: (state: FactoryState) => void): () => void;
  onLog(callback: (payload: { id: string; entry: LogEntry }) => void): () => void;
  on<T = unknown>(channel: string, callback: (payload: T) => void): () => void;
}

declare global {
  interface Window {
    factory: FactoryApi;
  }
}

export const factory = () => window.factory;

export type TicketActionResult = { ok?: boolean; error?: string };

export function useFactoryState() {
  const [state, setState] = useState<FactoryState | null>(null);
  const version = useRef(0);
  const refresh = useCallback(async () => {
    const request = ++version.current;
    const snapshot = await factory().state();
    if (request === version.current) setState(snapshot);
  }, []);

  useEffect(() => {
    const stop = factory().onState((snapshot) => {
      version.current++;
      setState(snapshot);
    });
    void refresh().catch((err) => toastError(errorText(err)));
    return () => { version.current++; stop(); };
  }, [refresh]);
  return [state, refresh] as const;
}

export function useEngines(customEngines: Settings['customEngines'] | undefined) {
  const [engines, setEngines] = useState<Engine[]>([]);
  const custom = JSON.stringify(customEngines || []);
  // Each call also looks for newly installed engines.
  const reload = useCallback(() => factory().invoke<Engine[]>('engines:list').then(setEngines), []);
  useEffect(() => {
    reload().catch((err) => toastError(`Could not list engines. ${errorText(err)}`));
  }, [reload, custom]);
  return [engines, reload] as const;
}

export function usePrettyShortcut(accelerator: string): string {
  const [pretty, setPretty] = useState('');
  useEffect(() => {
    factory().invoke<string>('feedback:pretty', accelerator).then(setPretty, () => setPretty(''));
  }, [accelerator]);
  return pretty;
}
