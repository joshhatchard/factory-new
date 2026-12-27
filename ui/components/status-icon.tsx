import { Circle, CircleAlert, CircleCheck, CircleDashed, CircleDot, CirclePause, CircleSlash, CircleX, GitPullRequest, LoaderCircle, Split, type LucideIcon } from 'lucide-react';
import type { IconName, Tone } from '@/lib/ticket-view';
import { cn } from '@/lib/utils';

const ICONS: Record<IconName, LucideIcon> = {
  draft: CircleDot,
  needs: CircleAlert,
  failed: CircleX,
  working: LoaderCircle,
  queued: Circle,
  waiting: CirclePause,
  review: GitPullRequest,
  merged: CircleCheck,
  closed: CircleSlash,
  split: Split,
};

export const TONE_TEXT: Record<Tone, string> = {
  attention: 'text-attention',
  working: 'text-working',
  done: 'text-done',
  failed: 'text-failed',
  neutral: 'text-muted-foreground',
};

export function StatusIcon({ icon, tone, label }: { icon: IconName | 'pending'; tone: Tone; label: string }) {
  const Icon = icon === 'pending' ? CircleDashed : ICONS[icon];
  return <Icon role="img" aria-label={label} className={cn('size-3.5 shrink-0', TONE_TEXT[tone], icon === 'working' && 'animate-spin')} />;
}
