import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';
import { errorText, useCall } from '@/lib/calls';
import { factory } from '@/lib/factory';

type ReportLink = { number: number; url: string };
type Draft = { id: string; repo: string; title: string; body: string; duplicate: ReportLink | null; lookupFailed: boolean };

export function FactoryReportAction({ appId, number, available }: { appId: string; number: number; available: boolean }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [filed, setFiled] = useState<ReportLink | null>(null);
  const [error, setError] = useState('');
  const [loading, load] = useCall(`preview-report:${appId}#${number}`);
  const [submitting, submit] = useCall(`submit-report:${appId}#${number}`);
  const busy = loading || submitting;
  const duplicate = draft?.duplicate;

  function changeOpen(next: boolean) {
    if (submitting || (next && loading)) return;
    setOpen(next);
    if (!next) return;
    setDraft(null);
    setFiled(null);
    setError('');
    void load(async () => {
      try { setDraft(await factory().invoke<Draft>('fixer:preview-report', appId, number)); }
      catch (err) { setError(errorText(err)); }
    });
  }

  function submitTicket() {
    if (!draft) return;
    void submit(async () => {
      setError('');
      try {
        setFiled(await factory().invoke<ReportLink>('fixer:submit-report', {
          id: draft.id, title: draft.title, body: draft.body, confirmed: true,
        }));
      } catch (err) { setError(errorText(err)); }
    });
  }

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      {available && <DialogTrigger asChild><Button variant="outline" size="sm" className="self-start">Draft Factory ticket</Button></DialogTrigger>}
      <DialogContent className="max-h-[calc(100%-2rem)] overflow-y-auto sm:max-w-2xl" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{filed ? 'Factory ticket submitted' : 'Draft Factory ticket'}</DialogTitle>
          <DialogDescription>
            {filed ? 'The ticket is waiting for manual approval.' : draft
              ? `Review what will be posted to ${draft.repo}. Remove any repository or ticket details you want to keep private.`
              : 'Preparing an editable report from this ticket’s timeline.'}
          </DialogDescription>
        </DialogHeader>
        {loading && <p role="status" className="flex items-center gap-2"><Spinner />Checking for existing reports…</p>}
        {draft && !filed && (
          <>
            {duplicate && <div className="flex flex-wrap items-center gap-2">
              <span>Possible existing report</span>
              <Button variant="outline" size="sm" onClick={() => factory().openUrl(duplicate.url)}>Open #{duplicate.number}</Button>
            </div>}
            {draft.lookupFailed && <p className="text-attention">Could not check GitHub for existing reports.</p>}
            <label className="grid gap-1.5">Title
              <Input value={draft.title} disabled={submitting} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
            </label>
            <label className="grid gap-1.5">Description (Markdown)
              <Textarea className="h-56" value={draft.body} disabled={submitting} onChange={(e) => setDraft({ ...draft, body: e.target.value })} />
            </label>
          </>
        )}
        {error && <p role="alert" className="text-failed">{error}</p>}
        <DialogFooter>
          <DialogClose asChild><Button variant="outline" disabled={submitting}>{filed ? 'Close' : 'Cancel'}</Button></DialogClose>
          {filed ? <Button onClick={() => factory().openUrl(filed.url)}>Open ticket #{filed.number}</Button>
            : draft && <Button disabled={busy || !draft.title.trim() || !draft.body.trim()} onClick={submitTicket}>
              {submitting && <Spinner />}{draft.duplicate ? 'Submit new Factory ticket' : 'Submit Factory ticket'}
            </Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
