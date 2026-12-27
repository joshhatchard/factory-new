import { CallButton } from '@/components/call-button';
import { factory } from '@/lib/factory';
import type { AppInfo } from '@/lib/types';

export function AppView({ app }: { app: AppInfo }) {
  const running = app.status === 'running';
  const call = (name: 'startApp' | 'stopApp' | 'restartApp') => () => factory()[name](app.id);
  return (
    <div className="flex min-w-0 flex-1 flex-col">
      <header className="drag flex items-center gap-2 border-b px-4 py-2">
        <h1 className="min-w-0 truncate font-semibold">{app.name}</h1>
        <span className="flex-1 text-xs text-muted-foreground">{app.status}</span>
        {running ? (
          <>
            <CallButton variant="outline" callKey={`stop:${app.id}`} call={call('stopApp')}>Stop</CallButton>
            <CallButton variant="outline" callKey={`restart:${app.id}`} call={call('restartApp')}>Restart</CallButton>
          </>
        ) : (
          <CallButton callKey={`start:${app.id}`} call={call('startApp')}>Start</CallButton>
        )}
      </header>
      <p className="p-4 font-mono text-xs break-all text-muted-foreground select-text">{app.path}</p>
    </div>
  );
}
