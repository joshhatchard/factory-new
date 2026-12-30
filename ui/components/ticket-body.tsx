// The ticket's text with its own tools: edit, tidy and close.
import { useState } from 'react';
import { CallButton } from '@/components/call-button';
import { Markdown } from '@/components/markdown';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';
import { useCall } from '@/lib/calls';
import { factory } from '@/lib/factory';
import type { TicketView } from '@/lib/ticket-view';

export function TicketBody({ view, appId, body }: { view: TicketView; appId: string; body: string }) {
  const key = `${appId}#${view.number}`;
  const [draft, setDraft] = useState<{ title: string; body: string } | null>(null);
  const [saving, save] = useCall(`edit:${key}`);
  const [closing, close] = useCall(`close:${key}`);

  if (draft) {
    return (
      <section className="flex flex-col gap-2" aria-label="Edit ticket">
        <Input aria-label="Title" value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
        <Textarea aria-label="Description" className="min-h-48" value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={() => setDraft(null)}>Cancel</Button>
          <Button
            size="sm"
            disabled={saving || !draft.title.trim()}
            onClick={() => save(async () => {
              await factory().invoke('tickets:edit', appId, view.number, draft);
              setDraft(null);
            })}
          >
            {saving && <Spinner />}Save
          </Button>
        </div>
      </section>
    );
  }

  const { edit, tidy, close: canClose } = view.tools;
  return (
    <section className="flex flex-col gap-3" aria-label="Description">
      {body ? <Markdown text={body} /> : <p className="text-muted-foreground">No description.</p>}
      <div className="flex flex-wrap gap-2">
        {edit && <Button variant="outline" size="sm" onClick={() => setDraft({ title: view.title, body })}>Edit</Button>}
        {tidy && (
          <CallButton variant="outline" callKey={`tidy:${key}`} call={() => factory().invoke('tickets:tidy', appId, view.number)}>
            Tidy
          </CallButton>
        )}
        {canClose && (
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button variant="ghost" size="sm" disabled={closing} className="ml-auto text-muted-foreground">
                {closing && <Spinner />}Close without fixing
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Close #{view.number} without fixing?</AlertDialogTitle>
                <AlertDialogDescription>The ticket is closed on GitHub. No fix is made.</AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel size="sm">Keep it open</AlertDialogCancel>
                <AlertDialogAction size="sm" variant="destructive" onClick={() => close(() => factory().invoke('tickets:close', appId, view.number))}>
                  Close ticket
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        )}
      </div>
    </section>
  );
}
