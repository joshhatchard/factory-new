// Ticket actions display refusals returned by the main process.
import { CopyDetails } from '@/components/copy-details';
import { useState } from 'react';
import { CallButton } from '@/components/call-button';
import { Markdown } from '@/components/markdown';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';
import { errorText, once, useCall } from '@/lib/calls';
import { factory, type TicketActionResult } from '@/lib/factory';
import { runReview, type ActionId, type TicketView } from '@/lib/ticket-view';

export function TicketActions({ view, appId, onOpenSettings, primaryOnly = false }: {
  view: TicketView;
  appId: string;
  onOpenSettings: () => void;
  primaryOnly?: boolean;
}) {
  const key = `${appId}#${view.number}`;
  const [error, setError] = useState('');
  const [noteOpen, setNoteOpen] = useState(false);
  const [note, setNote] = useState('');
  // What the merge dialog showed when it opened. A newer commit must be refused.
  const [acknowledging, setAcknowledging] = useState<{ id?: string; head?: string | null; detail: string } | null>(null);
  // Share one request per ticket across fixing, review and merge actions.
  const [fixing] = useCall(`fix:${key}`);

  async function act(call: () => Promise<TicketActionResult>) {
    await once(`fix:${key}`, async () => {
      setError('');
      try {
        const result = await call();
        if (result.error) return setError(result.error);
        setNoteOpen(false);
        setNote('');
      } catch (err) {
        setError(errorText(err));
      }
    });
  }

  function fix(channel: string, ...args: unknown[]) {
    return act(() => factory().invoke(channel, appId, view.number, ...args));
  }

  function button(id: ActionId, label: string, primary: boolean) {
    const variant = primary ? 'default' : 'outline';
    const common = { variant, size: 'sm' } as const;
    switch (id) {
      case 'retry-cancellation':
        return <CallButton key={id} {...common} callKey={`close:${key}`} call={() => factory().invoke('tickets:close', appId, view.number)}>{label}</CallButton>;
      case 'approve':
        return <CallButton key={id} {...common} callKey={`approve:${key}`} call={() => factory().invoke('tickets:approve', appId, view.number)}>{label}</CallButton>;
      case 'resume':
        return <CallButton key={id} {...common} callKey="setting:fixerPaused" call={() => factory().setSetting('fixerPaused', false)}>{label}</CallButton>;
      case 'open-pr':
        return <Button key={id} {...common} onClick={() => view.prUrl && factory().openUrl(view.prUrl)}>{label}</Button>;
      case 'open-settings':
        return <Button key={id} {...common} onClick={onOpenSettings}>{label}</Button>;
      case 'run-again':
        return <Button key={id} {...common} disabled={fixing} onClick={() => fix('fixer:run-again')}>{fixing && <Spinner />}{label}</Button>;
      case 'run-review':
        return <Button key={id} {...common} disabled={fixing} onClick={() => { setNoteOpen(false); void act(() => runReview(factory(), appId, view.number)); }}>{fixing && <Spinner />}{label}</Button>;
      case 'fix-again':
        return <Button key={id} {...common} variant={noteOpen ? 'outline' : variant} disabled={fixing} aria-expanded={noteOpen} onClick={() => setNoteOpen((open) => !open)}>{label}</Button>;
      case 'acknowledge-impact':
        return (
          <AlertDialog key={id} open={!!acknowledging} onOpenChange={(open) => setAcknowledging(open ? { id: view.actionId, head: view.actionHead, detail: view.detail } : null)}>
            <AlertDialogTrigger asChild>
              <Button variant={variant} size="sm" disabled={fixing}>{label}</Button>
            </AlertDialogTrigger>
            <AlertDialogContent className="data-[size=default]:sm:max-w-lg">
              <AlertDialogHeader>
                <AlertDialogTitle>Acknowledge impact on PR #{view.prNumber}?</AlertDialogTitle>
                <AlertDialogDescription>Factory requires a clean review and passing checks on this head.</AlertDialogDescription>
              </AlertDialogHeader>
              <div className="max-h-64 min-w-0 overflow-auto">
                <Markdown text={acknowledging?.detail || ''} />
                <p className="break-all font-mono text-xs">{acknowledging?.head}</p>
              </div>
              <AlertDialogFooter>
                <AlertDialogCancel size="sm">Cancel</AlertDialogCancel>
                <AlertDialogAction size="sm" onClick={() => fix('fixer:acknowledge-impact', acknowledging?.id)}>Acknowledge</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        );
    }
  }

  if (!view.actions.length && !error) return null;
  const actions = primaryOnly ? view.actions.filter((action) => action.primary) : view.actions;
  const canFix = actions.some((a) => a.id === 'fix-again');
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        {actions.map((a) => button(a.id, a.label, a.primary))}
      </div>
      {error && <p role="alert" className="text-xs text-failed">{error}<CopyDetails message={error} /></p>}
      {/* A refusal can change the buttons; the note stays in view. */}
      {(canFix || error) && noteOpen && (
        <div className="flex flex-col gap-2">
          <Textarea autoFocus aria-label="Note for the worker" placeholder="Anything to add? Optional" value={note} onChange={(e) => setNote(e.target.value)} />
          <Button size="sm" className="self-start" disabled={fixing} onClick={() => fix('fixer:fix-again', note)}>
            {fixing && <Spinner />}Start fixing
          </Button>
        </div>
      )}
    </div>
  );
}
