import { CopyDetails } from '@/components/copy-details';
import { useCallback, useEffect, useState } from 'react';
import { CallButton } from '@/components/call-button';
import { Button } from '@/components/ui/button';
import { factory } from '@/lib/factory';

type Status = 'ready' | 'missing' | 'login' | 'access' | 'error';
export type SetupEngine = 'claude' | 'codex';
type SetupStatus = {
  git: Status;
  github: { status: Status; login?: string };
  engines: Record<SetupEngine, Status>;
  engine: SetupEngine | null;
};

const ENGINES = {
  claude: { name: 'Claude Code', signIn: 'claude auth login', status: 'claude auth status' },
  codex: { name: 'Codex', signIn: 'codex login', status: 'codex login status' },
};

const cmd = (command: string) => <code className="select-text font-mono text-foreground">{command}</code>;
const install = (tool: string, name: string) => (
  <CallButton className="px-0" variant="link" callKey={`setup:help:${tool}`} call={() => factory().invoke('setup:help', tool)}>
    Install {name}
  </CallButton>
);

export function SetupView({ onAddApp }: { onAddApp: (engine?: SetupEngine) => Promise<void> }) {
  const [result, setResult] = useState<SetupStatus | null>(null);
  const [checking, setChecking] = useState(true);
  const [failed, setFailed] = useState(false);
  const check = useCallback(async () => {
    setChecking(true);
    setFailed(false);
    try {
      setResult(await factory().invoke<SetupStatus | null>('setup:check'));
    } catch {
      setFailed(true);
      setResult(null);
    } finally {
      setChecking(false);
    }
  }, []);
  useEffect(() => { void check(); }, [check]);

  return (
    <div className="flex min-w-0 flex-1 flex-col overflow-y-auto px-6 py-8">
      <div className="mx-auto flex w-full max-w-xl flex-col gap-5">
        <header className="drag">
          <h1 className="text-xl font-semibold">Set up Factory</h1>
          <p className="mt-1 text-sm text-muted-foreground">Connect your GitHub account and one coding CLI, then choose a local project.</p>
        </header>
        {result && (
          <div className="flex flex-col gap-4 text-sm">
            <section className="border-b pb-4">
              <h2 className="font-semibold">Git</h2>
              {result.git === 'ready' && <p className="text-done">Installed</p>}
              {result.git === 'missing' && <p>Git is missing. On a Mac, run {cmd('xcode-select --install')} in Terminal.</p>}
              {result.git === 'error' && <p>Git could not run. Check {cmd('git --version')} in Terminal.</p>}
            </section>
            <section className="border-b pb-4">
              <h2 className="font-semibold">GitHub CLI</h2>
              {result.github.status === 'ready' && <p className="text-done">Connected as {result.github.login}</p>}
              {result.github.status === 'missing' && <p>Factory couldn’t find <code>gh</code>. {install('gh', 'GitHub CLI')}</p>}
              {result.github.status === 'login' && <p>Sign in from Terminal with {cmd('gh auth login --hostname github.com --web')} and follow GitHub’s browser prompts.</p>}
              {result.github.status === 'access' && <p>GitHub refused access. Check the active account and organization authorization with {cmd('gh auth status')}.</p>}
              {result.github.status === 'error' && <p>Could not check GitHub. Check your connection and run {cmd('gh auth status')} in Terminal.</p>}
            </section>
            <section className="border-b pb-4">
              <h2 className="font-semibold">Coding CLI</h2>
              <p className="text-muted-foreground">Either provider is enough.</p>
              {(Object.keys(ENGINES) as SetupEngine[]).map((id) => {
                const { name, signIn, status } = ENGINES[id];
                const found = result.engines[id];
                return (
                  <div key={id} className="mt-2">
                    <p className="font-medium">{name}</p>
                    {found === 'ready' && <p className="text-done">Signed in</p>}
                    {found === 'missing' && <p>Factory couldn’t find it. {install(id, name)}</p>}
                    {found === 'login' && <p>Sign in from Terminal with {cmd(signIn)} and follow the provider’s prompts.</p>}
                    {found === 'error' && <p>Could not check sign-in. Run {cmd(status)} in Terminal and check for CLI updates.</p>}
                  </div>
                );
              })}
            </section>
            <section>
              <h2 className="font-semibold">Project checkout</h2>
              <p className="text-muted-foreground">Choose a local checkout from GitHub with Issues enabled and write access for your account. Install your project’s runtime separately.</p>
              {result.github.status === 'ready' && <p className="mt-1 text-muted-foreground">For HTTPS Git remotes, run {cmd('gh auth setup-git')} in Terminal to use your GitHub CLI login.</p>}
              {result.engine && <p className="mt-1 text-muted-foreground">Factory will use {ENGINES[result.engine].name} for this project.</p>}
            </section>
          </div>
        )}
        <p className="sr-only" role="status">{checking ? 'Checking setup…' : result ? 'Setup check complete.' : ''}</p>
        {failed && <p className="text-sm text-failed" role="alert">Could not check setup. Try again.<CopyDetails message="Could not check setup" /></p>}
        <div className="flex flex-wrap gap-2">
          <CallButton callKey="add-app" call={() => onAddApp(result?.engine || undefined)} disabled={checking || !result?.engine}>Add project</CallButton>
          <Button size="sm" variant="outline" onClick={check} disabled={checking}>{checking ? 'Checking…' : 'Check again'}</Button>
          <CallButton variant="ghost" callKey="add-app" call={() => onAddApp()}>Add a local app</CallButton>
        </div>
      </div>
    </div>
  );
}
