import { Button } from '@/components/ui/button';
import { quotaProviders, summarizeQuota } from '@/lib/provider-quota';
import type { ProviderUsage } from '@/lib/types';

const percent = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 2 });

export function ProviderQuota({ providers, onOpen }: { providers?: ProviderUsage; onOpen: () => void }) {
  return (
    <section aria-label="Provider quota" className="shrink-0 border-t pt-1 text-xs">
      <Button variant="ghost" size="xs" aria-label="Open Usage limits settings" onClick={onOpen}
        className="w-full justify-start px-2 text-muted-foreground">
        Usage limits
      </Button>
      <ul className="grid gap-1 px-2">
        {quotaProviders.map(({ id, name }) => {
          const { windows, more } = summarizeQuota(providers?.[id]?.windows);
          return (
            <li key={id} className="grid grid-cols-[3.25rem_minmax(0,1fr)] items-start gap-1">
              <div className="font-medium">
                {name}
                {more > 0 && <div className="font-normal text-muted-foreground" aria-label={`${more} more windows in Usage limits`}>+{more} more</div>}
              </div>
              {windows.length === 0 ? <span className="text-right text-muted-foreground">Unavailable</span> : (
                <ul className="grid gap-1">
                  {windows.map(({ name: windowName, label, used, fresh, resetsAt }) => {
                    const status = used !== null ? `${percent.format(used / 100)} used` : fresh ? 'Unavailable' : 'Stale';
                    const reset = resetsAt ? `Resets ${new Date(resetsAt).toLocaleString()}` : 'Reset time unavailable';
                    return (
                      <li key={`${windowName}:${resetsAt}`} title={`${label} · ${status} · ${reset}`}>
                        <div className="flex justify-between gap-1.5">
                          <span className="truncate text-muted-foreground">{label}</span>
                          <span className="shrink-0 tabular-nums">{status}</span>
                        </div>
                        {used !== null && (
                          <div aria-hidden="true" className="mt-0.5 h-0.5 overflow-hidden rounded-full bg-accent">
                            <div className="h-full bg-muted-foreground" style={{ width: `${used}%` }} />
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
