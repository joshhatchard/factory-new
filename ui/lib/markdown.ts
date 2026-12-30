// Markdown-lite for tickets and reviewer notes. It only produces data: the
// component renders it as React text, so markup in a ticket stays text.
export type Span =
  | { type: 'text' | 'code'; text: string }
  | { type: 'bold'; spans: Span[] }
  | { type: 'link'; text: string; url: string };

export type Block =
  | { type: 'heading'; spans: Span[] }
  | { type: 'paragraph'; lines: Span[][] }
  | { type: 'list'; items: Span[][] }
  | { type: 'code'; text: string };

const INLINE = /\*\*(.+?)\*\*|`([^`\n]+)`|!?\[([^\]\n]*)\]\((https?:\/\/[^)\s]+)\)/g;

function inline(line: string): Span[] {
  const spans: Span[] = [];
  let from = 0;
  for (const m of line.matchAll(INLINE)) {
    if (m.index > from) spans.push({ type: 'text', text: line.slice(from, m.index) });
    if (m[1] !== undefined) spans.push({ type: 'bold', spans: inline(m[1]) });
    else if (m[2] !== undefined) spans.push({ type: 'code', text: m[2] });
    else spans.push({ type: 'link', text: m[3] || m[4], url: m[4] });
    from = m.index + m[0].length;
  }
  if (from < line.length) spans.push({ type: 'text', text: line.slice(from) });
  return spans;
}

function textBlocks(source: string): Block[] {
  const blocks: Block[] = [];
  let open: Block | null = null;
  for (const line of source.split('\n')) {
    const heading = line.match(/^#{1,6}\s+(.*)$/);
    const item = line.match(/^\s*(?:[-*•]|\d+\.)\s+(?:\[[ xX]\]\s+)?(.*)$/);
    if (!line.trim()) open = null;
    else if (heading) {
      blocks.push({ type: 'heading', spans: inline(heading[1]) });
      open = null;
    } else if (item) {
      if (open?.type !== 'list') blocks.push((open = { type: 'list', items: [] }));
      open.items.push(inline(item[1]));
    } else {
      if (open?.type !== 'paragraph') blocks.push((open = { type: 'paragraph', lines: [] }));
      open.lines.push(inline(line.replace(/^>\s?/, '')));
    }
  }
  return blocks;
}

export function parseMarkdown(source: string): Block[] {
  return String(source || '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .split('```')
    .flatMap((part, i): Block[] => (i % 2 ? [{ type: 'code', text: part.replace(/^[\w-]*\n|\n$/g, '') }] : textBlocks(part)));
}
