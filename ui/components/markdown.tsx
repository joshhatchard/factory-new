import { factory } from '@/lib/factory';
import { parseMarkdown, type Span } from '@/lib/markdown';
import { Button } from '@/components/ui/button';

function Spans({ spans }: { spans: Span[] }) {
  return spans.map((span, i) => {
    if (span.type === 'bold') return <strong key={i} className="font-semibold text-foreground"><Spans spans={span.spans} /></strong>;
    if (span.type === 'code') return <code key={i} className="rounded-sm bg-accent px-1 font-mono text-xs">{span.text}</code>;
    if (span.type === 'link') {
      return (
        <Button key={i} variant="link" className="h-auto p-0 whitespace-normal text-link" onClick={() => factory().openUrl(span.url)}>
          {span.text}
        </Button>
      );
    }
    return <span key={i}>{span.text}</span>;
  });
}

export function Markdown({ text }: { text: string }) {
  return (
    <div className="flex flex-col gap-2 break-words text-secondary-foreground select-text">
      {parseMarkdown(text).map((block, i) => {
        if (block.type === 'code') {
          return <pre key={i} className="max-h-48 overflow-auto rounded-lg border bg-background p-2 font-mono text-xs whitespace-pre-wrap">{block.text}</pre>;
        }
        if (block.type === 'heading') {
          return <h3 key={i} className="mt-1 font-semibold text-foreground"><Spans spans={block.spans} /></h3>;
        }
        if (block.type === 'list') {
          return (
            <ul key={i} className="flex list-disc flex-col gap-1 pl-4 marker:text-subtle">
              {block.items.map((item, j) => <li key={j}><Spans spans={item} /></li>)}
            </ul>
          );
        }
        return (
          <p key={i}>
            {block.lines.map((line, j) => <span key={j} className="block"><Spans spans={line} /></span>)}
          </p>
        );
      })}
    </div>
  );
}
