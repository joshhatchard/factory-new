// The feedback draft and its optional screenshot.
import { CopyDetails } from '@/components/copy-details';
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
import { errorText, toastError } from '@/lib/calls';
import { factory } from '@/lib/factory';
import type { FeedbackInit } from '@/lib/types';
import { cn } from '@/lib/utils';

// encodeURI leaves # and ? alone, and both can appear in a folder name.
const fileUrl = (path: string) => `file://${encodeURI(path).replace(/#/g, '%23').replace(/\?/g, '%3F')}`;
const cancel = () => factory().invoke('feedback:cancel').catch((err) => toastError(errorText(err)));

type Attachment = Pick<FeedbackInit, 'screenshot' | 'screenNotice'>;
type CaptureChannel = 'feedback:attach' | 'feedback:request-screen' | 'feedback:try-anyway';

function FeedbackForm({ init }: { init: FeedbackInit }) {
  const appSelect = useId();
  const attach = useId();
  const [appId, setAppId] = useState(init.apps.find((a) => a.id === init.defaultAppId)?.id || init.apps[0]?.id || '');
  const [include, setInclude] = useState(true);
  const [{ screenshot, screenNotice }, setAttachment] = useState<Attachment>(init);
  const [capturing, setCapturing] = useState(false);
  const [captureError, setCaptureError] = useState('');
  const [submitError, setSubmitError] = useState('');
  const takingShot = useRef(false);
  const [comment, setComment] = useState('');
  const [sending, setSending] = useState(false);
  const sent = useRef(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const noApps = !init.apps.length;

  async function attachScreenshot(channel: CaptureChannel) {
    if (takingShot.current || sent.current) return;
    takingShot.current = true;
    setCapturing(true);
    setCaptureError('');
    try {
      const attachment = await factory().invoke<Attachment>(channel);
      setAttachment(attachment);
      if (attachment.screenshot !== screenshot) setInclude(true);
    } catch (err) {
      setCaptureError(errorText(err));
    } finally {
      takingShot.current = false;
      setCapturing(false);
      box.current?.focus();
    }
  }

  async function send() {
    if (noApps || sent.current || takingShot.current) return;
    if (!comment.trim()) return box.current?.focus();
    sent.current = true;
    setSending(true);
    setSubmitError('');
    try {
      await factory().invoke('feedback:submit', { appId, comment: comment.trim(), includeScreenshot: include });
    } catch (err) {
      sent.current = false;
      setSending(false);
      setSubmitError(errorText(err));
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
      if (e.key === 'Escape' && !sent.current && !takingShot.current) cancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <main className="flex h-screen flex-col gap-2.5 overflow-hidden p-3.5">
      <header className="flex items-center gap-2">
        <h1 className="flex-1 text-lg font-semibold">Give feedback</h1>
        <Label htmlFor={appSelect} className="font-normal text-muted-foreground">App</Label>
        <Select value={appId} onValueChange={setAppId} disabled={noApps || sending || capturing}>
          <SelectTrigger id={appSelect} size="sm" className="max-w-56"><SelectValue placeholder="No apps" /></SelectTrigger>
          <SelectContent position="popper">
            {init.apps.map((a) => <SelectItem key={a.id} value={a.id}>{a.name}</SelectItem>)}
          </SelectContent>
        </Select>
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto p-px">
        <Textarea
          ref={box}
          autoFocus
          aria-label="What should change?"
          placeholder="What should change? e.g. The export button is cut off on small windows"
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          readOnly={sending}
          className="min-h-28 flex-1 resize-none [field-sizing:fixed]"
        />
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" disabled={sending || capturing}
            onClick={() => attachScreenshot('feedback:attach')}>
            {capturing && <Spinner />}{screenshot ? 'Replace screenshot' : 'Attach screenshot'}
          </Button>
          {screenshot && (
            <Label htmlFor={attach} className="font-normal">
              <Switch id={attach} size="sm" checked={include} disabled={sending || capturing} onCheckedChange={setInclude} />
              Include screenshot
            </Label>
          )}
        </div>
        {screenNotice === 'intro' && (
          <section aria-label="Screen recording" className="flex flex-col items-start gap-2 rounded-xl border p-3">
            <p className="text-sm text-secondary-foreground">macOS may ask for Screen Recording access when you take a screenshot.</p>
            <Button size="sm" disabled={sending || capturing} onClick={() => attachScreenshot('feedback:request-screen')}>Take screenshot</Button>
          </section>
        )}
        {screenNotice === 'blocked' && (
          <section aria-label="Screen recording" className="flex flex-col gap-2 rounded-xl border border-attention/30 bg-attention/5 p-3">
            <p className="text-sm text-secondary-foreground">
              Turn on Factory in System Settings under Privacy &amp; Security, Screen &amp; System Audio Recording. macOS may require a restart. You can file this draft without a screenshot.
            </p>
            <div className="flex flex-wrap gap-2">
              <CallButton variant="outline" callKey="feedback:screen-settings" call={() => factory().invoke('feedback:screen-settings')}>Open System Settings</CallButton>
              <Button variant="outline" size="sm" disabled={sending || capturing} onClick={() => attachScreenshot('feedback:try-anyway')}>It's on, try anyway</Button>
            </div>
          </section>
        )}
        {captureError && <p role="alert" className="text-sm text-failed">Could not attach screenshot. {captureError}<CopyDetails message={captureError} /></p>}
        {screenshot && <img src={fileUrl(screenshot)} alt="Your screenshot" className={cn('max-h-40 w-full shrink-0 rounded-xl border bg-card object-contain', !include && 'opacity-40')} />}
      </div>
      {submitError && <p role="alert" className="max-h-24 overflow-y-auto text-sm text-failed">Could not file ticket. {submitError}<CopyDetails message={submitError} /></p>}
      <footer className="flex items-center gap-2">
        <p className="min-w-0 flex-1 text-xs text-muted-foreground">
          {noApps ? 'Add an app in the Factory window first.' : init.autoApprove ? 'Auto-approve is on. Work starts right away.' : 'The ticket waits for your approval.'}
        </p>
        <Button variant="ghost" size="sm" disabled={sending || capturing} onClick={cancel}>Cancel</Button>
        <Button size="sm" disabled={noApps || sending || capturing} onClick={send}>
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
      {init && <FeedbackForm init={init} />}
      {error && <p role="alert" className="p-4 text-failed">Feedback could not open. {error}<CopyDetails message={error} /></p>}
      <Toaster theme="dark" />
    </>
  );
}
