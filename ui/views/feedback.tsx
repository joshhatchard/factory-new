// The small window that opens after a screenshot: say what should change.
import { useEffect, useId, useRef, useState } from 'react';
import { toast } from 'sonner';
import { CallButton } from '@/components/call-button';
import { Button } from '@/components/ui/button';
import { Kbd } from '@/components/ui/kbd';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { Toaster } from '@/components/ui/sonner';
import { errorText } from '@/lib/calls';
import { factory } from '@/lib/factory';
import type { FeedbackInit } from '@/lib/types';
import { cn } from '@/lib/utils';

// encodeURI leaves # and ? alone, and both can appear in a folder name.
const fileUrl = (path: string) => `file://${encodeURI(path).replace(/#/g, '%23').replace(/\?/g, '%3F')}`;
const cancel = () => factory().invoke('feedback:cancel').catch((err) => toast.error(errorText(err)));

function Permission() {
  const button = (channel: string, label: string) => (
    <CallButton variant="outline" callKey={channel} call={() => factory().invoke(channel)}>{label}</CallButton>
  );
  return (
    <section aria-label="Screen recording" className="flex flex-col gap-2 rounded-xl border border-attention/30 bg-attention/5 p-3">
      <p className="font-semibold">Factory can't take screenshots yet.</p>
      <p className="text-secondary-foreground">
        Turn on Factory in System Settings, under Privacy &amp; Security, Screen &amp; System Audio Recording. Then restart Factory. You can still file this without a screenshot.
      </p>
      <div className="flex flex-wrap gap-2">
        {button('feedback:screen-settings', 'Open System Settings')}
        {button('feedback:relaunch', 'Restart Factory')}
        {button('feedback:try-anyway', "It's on, try anyway")}
      </div>
    </section>
  );
}

function CaptureIntro({ onContinue }: { onContinue: () => void }) {
  return (
    <main className="flex h-screen flex-col items-start justify-center gap-3 p-5">
      <h1 className="text-lg font-semibold">Attach a screenshot</h1>
      <p className="text-sm text-secondary-foreground">
        macOS may ask for Screen Recording access so Factory can capture the area you choose.
      </p>
      <div className="flex gap-2">
        <CallButton callKey="feedback:request-screen" call={() => factory().invoke('feedback:request-screen')}>Take screenshot</CallButton>
        <Button size="sm" variant="outline" onClick={onContinue}>Continue with text</Button>
      </div>
    </main>
  );
}

function FeedbackForm({ init }: { init: FeedbackInit }) {
  const appSelect = useId();
  const attach = useId();
  const [appId, setAppId] = useState(init.apps.find((a) => a.id === init.defaultAppId)?.id || init.apps[0]?.id || '');
  const [include, setInclude] = useState(true);
  const [comment, setComment] = useState('');
  const [sending, setSending] = useState(false);
  const sent = useRef(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const noApps = !init.apps.length;

  async function send() {
    if (noApps || sent.current) return;
    if (!comment.trim()) return box.current?.focus();
    sent.current = true;
    setSending(true);
    try {
      await factory().invoke('feedback:submit', { appId, comment: comment.trim(), includeScreenshot: include });
    } catch (err) {
      sent.current = false;
      setSending(false);
      toast.error(errorText(err));
    }
  }

  const sendRef = useRef(send);
  sendRef.current = send;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // An open app menu handles its own Escape first.
      if (e.defaultPrevented || e.isComposing) return;
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        sendRef.current();
      }
      if (e.key === 'Escape') cancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <main className="flex h-screen flex-col gap-2.5 overflow-hidden p-3.5">
      <header className="flex items-center gap-2">
        <h1 className="flex-1 text-lg font-semibold">Give feedback</h1>
        <Label htmlFor={appSelect} className="font-normal text-muted-foreground">App</Label>
        <Select value={appId} onValueChange={setAppId} disabled={noApps}>
          <SelectTrigger id={appSelect} size="sm" className="max-w-56"><SelectValue placeholder="No apps" /></SelectTrigger>
          <SelectContent position="popper">
            {init.apps.map((a) => <SelectItem key={a.id} value={a.id}>{a.name}</SelectItem>)}
          </SelectContent>
        </Select>
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto p-px">
        {init.screenNotice === 'blocked' && <Permission />}
        {init.screenshot && (
          <>
            <img src={fileUrl(init.screenshot)} alt="Your screenshot" className={cn('min-h-24 w-full flex-1 basis-0 rounded-xl border bg-card object-contain', !include && 'opacity-40')} />
            <Label htmlFor={attach} className="font-normal">
              <Switch id={attach} size="sm" checked={include} onCheckedChange={setInclude} />
              Attach screenshot
            </Label>
          </>
        )}
        <Textarea
          ref={box}
          autoFocus
          aria-label="What should change?"
          placeholder="What should change? e.g. The export button is cut off on small windows"
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          className={cn('min-h-24 shrink-0 resize-none [field-sizing:fixed]', !init.screenshot && 'flex-1 shrink')}
        />
      </div>
      <footer className="flex items-center gap-2">
        <p className="min-w-0 flex-1 text-xs text-muted-foreground">
          {noApps ? 'Add an app in the Factory window first.' : init.autoApprove ? 'Auto-approve is on. Work starts right away.' : 'The ticket waits for your approval.'}
        </p>
        <Button variant="ghost" size="sm" onClick={cancel}>Cancel</Button>
        <Button size="sm" disabled={noApps || sending} onClick={send}>
          {sending && <Spinner />}File ticket
          <Kbd className="bg-black/20 text-primary-foreground">⌘↩</Kbd>
        </Button>
      </footer>
    </main>
  );
}

export function FeedbackView() {
  const [init, setInit] = useState<FeedbackInit | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    factory().invoke<FeedbackInit>('feedback:init').then(setInit, (err) => setError(errorText(err)));
  }, []);
  return (
    <>
      {init?.screenNotice === 'intro'
        ? <CaptureIntro onContinue={() => setInit({ ...init, screenNotice: null })} />
        : init && <FeedbackForm init={init} />}
      {error && <p role="alert" className="p-4 text-failed">Feedback could not open. {error}</p>}
      <Toaster theme="dark" />
    </>
  );
}
