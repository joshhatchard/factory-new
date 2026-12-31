import type { ProviderUsage } from './types';

type QuotaWindow = ProviderUsage[string]['windows'][number];

export const quotaProviders = [
  { id: 'claude', name: 'Claude' },
  { id: 'codex', name: 'GPT' },
] as const;

const windowLabels: Readonly<Record<string, string>> = {
  five_hour: 'Session',
  seven_day: 'Weekly',
  seven_day_opus: 'Opus weekly',
  seven_day_sonnet: 'Sonnet weekly',
  seven_day_fable: 'Fable weekly',
  'codex · 300 min': 'Session',
  'codex · 10080 min': 'Weekly',
};

export function quotaUsed(window: QuotaWindow): number | null {
  const { fresh, remaining } = window;
  return fresh && Number.isFinite(remaining) && remaining >= 0 && remaining <= 100 ? 100 - remaining : null;
}

export function summarizeQuota(windows: QuotaWindow[] = []) {
  const ranked = windows.map((window) => {
    const label = Object.hasOwn(windowLabels, window.name) ? windowLabels[window.name] : window.name.replaceAll('_', ' ');
    const used = quotaUsed(window);
    const order = label === 'Session' ? 0 : label === 'Weekly' ? 1 : used !== null ? 2 : 3;
    return { ...window, label, used, order };
  }).sort((a, b) => a.order - b.order);
  return { windows: ranked.slice(0, 2), more: Math.max(0, ranked.length - 2) };
}
