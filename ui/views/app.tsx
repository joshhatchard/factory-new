import { CopyDetails } from '@/components/copy-details';
import { useId } from 'react';
import { AppLog } from '@/components/app-log';
import { CallButton } from '@/components/call-button';
import { EngineSelect } from '@/components/engine-select';
import { SavedField } from '@/components/saved-field';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Field, FieldLabel } from '@/components/ui/field';
import { Switch } from '@/components/ui/switch';
import { ticketWorkStatus, updateStatusText } from '@/lib/app-switcher';
import { useCall } from '@/lib/calls';
import { factory } from '@/lib/factory';
import { clockTime } from '@/lib/ticket-view';
import type { AppInfo, Engine, FactoryState } from '@/lib/types';
import { cn } from '@/lib/utils';

const STATUS: Record<AppInfo['status'], { label: string; dot: string }> = {
  running: { label: 'Running', dot: 'bg-done' },
  crashed: { label: 'Crashed', dot: 'bg-failed' },
  stopped: { label: 'Stopped', dot: 'bg-subtle' },
};

function checkResult(check: AppInfo['check']): { text: string; tone: string } {
  if (!check) return { text: 'Not checked for updates yet.', tone: 'text-muted-foreground' };
  if (check.status === 'up-to-date') return { text: `Up to date at ${clockTime(check.at)}.`, tone: 'text-muted-foreground' };
  if (check.status === 'updated') return { text: `Updated at ${clockTime(check.at)}.`, tone: 'text-muted-foreground' };
  return { text: check.reason || check.status, tone: check.status === 'error' ? 'text-failed' : 'text-attention' };
}

function FactoryWorkButton({ paused }: { paused: boolean }) {
  return (
    <CallButton variant="outline" callKey="setting:fixerPaused" call={() => factory().setSetting('fixerPaused', !paused)}>
      {paused ? 'Resume ticket work' : 'Pause ticket work'}
    </CallButton>
  );
}

function FactoryWorkStatus({ state }: { state: FactoryState }) {
  const { updater } = state;
  return (
    <>
      <p>Ticket work · {ticketWorkStatus(state)}</p>
      {updater && <p role="status" className={updater.error ? 'text-failed' : 'text-muted-foreground'}>{updateStatusText(updater)}{updater.error && <CopyDetails message={updater.message} />}</p>}
    </>
  );
}

export function FactoryView({ state }: { state: FactoryState }) {
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
      <header className="drag flex flex-wrap items-center gap-2 border-b px-4 py-2">
        <h1 className="text-lg font-semibold">Factory</h1>
        <span className="flex flex-1 items-center gap-1.5 text-xs text-muted-foreground">
          <span className="size-2 rounded-full bg-done" />Running
        </span>
        <FactoryWorkButton paused={state.settings.fixerPaused} />
      </header>
      <div className="p-4 text-xs break-words select-text"><FactoryWorkStatus state={state} /></div>
    </div>
  );
}

export function AppView({ app, engines, state }: { app: AppInfo; engines: Engine[]; state: FactoryState }) {
  const pullId = useId();
  const [updating, update] = useCall(`app:${app.id}`);
  const [removing, remove] = useCall(`remove:${app.id}`);
  const running = app.status === 'running';
  const status = STATUS[app.status];
  const check = checkResult(app.check);
  const save = (patch: Partial<AppInfo>) => factory().updateApp(app.id, patch);
  const call = (name: 'startApp' | 'stopApp' | 'restartApp' | 'checkApp' | 'revealApp') => () => factory()[name](app.id);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden overflow-y-auto">
      <header className="drag flex flex-wrap items-center gap-2 border-b px-4 py-2">
        <h1 className="min-w-0 truncate text-lg font-semibold">{app.name}</h1>
        <span className="flex flex-1 items-center gap-1.5 text-xs text-muted-foreground">
          <span className={cn('size-2 rounded-full', status.dot)} />{status.label}
        </span>
        {app.isFactory ? (
          <FactoryWorkButton paused={state.settings.fixerPaused} />
        ) : running ? (
          <>
            <CallButton variant="outline" callKey={`stop:${app.id}`} call={call('stopApp')}>Stop</CallButton>
            <CallButton variant="outline" callKey={`restart:${app.id}`} call={call('restartApp')}>Restart</CallButton>
          </>
        ) : (
          <CallButton callKey={`start:${app.id}`} call={call('startApp')}>Start</CallButton>
        )}
        {!app.isFactory && <CallButton variant="outline" callKey={`check:${app.id}`} call={call('checkApp')}>Check now</CallButton>}
        <CallButton variant="ghost" callKey={`reveal:${app.id}`} call={call('revealApp')}>Open folder</CallButton>
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button variant="ghost" size="sm" disabled={removing} className="text-failed">Remove</Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Remove {app.name}?</AlertDialogTitle>
              <AlertDialogDescription>{app.isFactory ? 'Factory removes the checkout registration and keeps the folder on disk.' : 'Factory stops it and forgets it. The folder is not touched.'}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel size="sm">Keep it</AlertDialogCancel>
              <AlertDialogAction size="sm" variant="destructive" onClick={() => remove(() => factory().removeApp(app.id))}>
                {app.isFactory ? 'Remove checkout' : 'Remove app'}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </header>
      <div className="flex flex-col gap-3 p-4">
        <div className="text-xs break-words select-text">
          {app.isFactory ? <FactoryWorkStatus state={state} /> : <p className={check.tone}>{check.text}{app.check?.status === 'error' && <CopyDetails message={check.text} />}</p>}
          <p className="font-mono break-all text-muted-foreground">{app.path}</p>
        </div>
        <div className="grid grid-cols-2 gap-3">
          {!app.isFactory && <SavedField className="col-span-2" label="Run command" value={app.runCommand} inputClassName="font-mono" onSave={(runCommand) => save({ runCommand })} />}
          <SavedField label="Branch" value={app.branch} inputClassName="font-mono" onSave={(branch) => save({ branch: branch || 'main' })} />
          <SavedField label="GitHub repo" value={app.repo || ''} placeholder="owner/name" inputClassName="font-mono" onSave={(repo) => save({ repo: repo || null })} />
          <Field className="gap-1">
            <FieldLabel className="text-xs text-muted-foreground">Engine for this app</FieldLabel>
            <EngineSelect label="Engine for this app" value={app.engine} engines={engines} disabled={updating} onChange={(engine) => update(() => save({ engine: engine || null }))} />
          </Field>
          {!app.isFactory && <Field orientation="horizontal" className="self-end pb-1">
            <Switch id={pullId} checked={app.autoPull} disabled={updating} onCheckedChange={(autoPull) => update(() => save({ autoPull }))} />
            <FieldLabel htmlFor={pullId} className="font-normal">Pull and restart when {app.branch} changes</FieldLabel>
          </Field>}
        </div>
      </div>
      {!app.isFactory && <AppLog appId={app.id} />}
    </div>
  );
}
