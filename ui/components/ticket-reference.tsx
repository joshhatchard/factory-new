import { factory } from '@/lib/factory';
import type { TicketView } from '@/lib/ticket-view';

export function TicketReference({ view }: { view: TicketView }) {
  return (
    <span className="font-mono text-xs text-muted-foreground">
      Ticket #{view.number}
      {' · '}
      {view.prUrl
        ? <a className="whitespace-nowrap underline underline-offset-2" href={view.prUrl} onClick={(event) => {
          event.preventDefault();
          if (view.prUrl) void factory().openUrl(view.prUrl);
        }}>PR #{view.prNumber}</a>
        : 'No PR yet'}
    </span>
  );
}
