import { Check, ChevronRight } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { useCall } from '@/lib/calls';
import { factory } from '@/lib/factory';
import { quotaProviders, quotaResetCountdown, summarizeQuota } from '@/lib/provider-quota';
import { clockTime } from '@/lib/ticket-view';
import type { Engine, ProviderUsage } from '@/lib/types';
import { cn } from '@/lib/utils';

const percent = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 2 });
const providerIds = new Set<string>(quotaProviders.map(({ id }) => id));

export function ProviderQuota({ providers, engines, defaultEngine, cooldowns, onOpen }: {
  providers?: ProviderUsage;
  engines: Engine[];
  defaultEngine: string;
  cooldowns?: Record<string, number>;
  onOpen: () => void;
}) {
  const [busy, run] = useCall('setting:defaultEngine');
  const [now, setNow] = useState(Date.now);
  const ticking = Object.values(providers ?? {}).some(({ windows }) => windows.some(({ resetsAt }) => resetsAt !== null && resetsAt > now));
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [ticking]);

  const rows = [
    ...quotaProviders.map((provider) => engines.find(({ id }) => id === provider.id) ?? { ...provider, installed: undefined }),
    ...engines.filter(({ id, installed }) => installed && !providerIds.has(id)),
  ];

  return (
    <section aria-label="Usage limits and default engine" className="shrink-0 border-t pt-1 text-xs">
      <Button variant="ghost" size="xs" aria-label="Open Usage limits settings" onClick={onOpen}
        className="w-full justify-between px-2 text-muted-foreground">
        Usage limits <ChevronRight />
      </Button>
      <ul className="grid max-h-56 gap-1 overflow-y-auto p-1">
        {rows.map(({ id, name, installed }) => {
          const { windows, more } = summarizeQuota(providers?.[id]?.windows);
          const selected = id === defaultEngine;
          const canSelect = installed && !busy;
          const until = cooldowns?.[id];
          return (
            <li key={id} className="min-w-0">
              <Button variant="ghost" size="xs" aria-pressed={selected} disabled={!canSelect}
                title={installed ? `Set ${name} as default engine` : undefined}
                className="w-full justify-start px-1 aria-pressed:bg-sidebar-accent aria-pressed:text-sidebar-accent-foreground"
                onClick={() => { if (canSelect && !selected) run(() => factory().setSetting('defaultEngine', id)); }}>
                <span className="flex size-3 shrink-0 items-center" aria-hidden="true">{selected && <Check />}</span>
                <span className="min-w-0 flex-1 truncate text-left">{name}</span>
                <span className={cn('shrink-0 font-normal', installed && until ? 'text-attention' : 'text-muted-foreground')}>
                  {installed === false ? 'Not found' : installed && (until ? `Resets ${clockTime(until)}` : 'Ready')}
                </span>
              </Button>
              {windows.length > 0 ? (
                <ul className="mx-2 my-1 grid gap-1.5 border-l pl-2">
                  {windows.map(({ name: windowName, label, used, fresh, resetsAt }) => {
                    const expired = resetsAt !== null && resetsAt <= now;
                    const usage = expired ? null : used;
                    const status = usage !== null ? `${percent.format(usage / 100)} used` : fresh && !expired ? 'Unavailable' : 'Stale';
                    const countdown = quotaResetCountdown(resetsAt, now);
                    const reset = resetsAt !== null ? `Resets ${new Date(resetsAt).toLocaleString()}` : 'Reset time unavailable';
                    return (
                      <li key={`${windowName}:${resetsAt}`} title={`${label} · ${status} · ${reset}`}>
                        <div className="flex justify-between gap-1.5">
                          <span className="truncate text-muted-foreground">{label}</span>
                          <span className="shrink-0 tabular-nums">{status}</span>
                        </div>
                        <div className="flex items-center gap-2">
                          {usage !== null && (
                            <div aria-hidden="true" className="h-0.5 flex-1 overflow-hidden rounded-full bg-accent">
                              <div className="h-full bg-muted-foreground" style={{ width: `${usage}%` }} />
                            </div>
                          )}
                          {countdown && <span className="ml-auto shrink-0 text-muted-foreground tabular-nums">{countdown}</span>}
                        </div>
                      </li>
                    );
                  })}
                  {more > 0 && <li className="text-muted-foreground" aria-label={`${more} more windows in Usage limits`}>+{more} more</li>}
                </ul>
              ) : providerIds.has(id) && <p className="mx-2 my-1 border-l pl-2 text-muted-foreground">Quota unavailable</p>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
