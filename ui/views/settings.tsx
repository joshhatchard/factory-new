import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Automation } from '@/components/settings/automation';
import { EngineSettings } from '@/components/settings/engines';
import { FeedbackSettings } from '@/components/settings/feedback';
import { General } from '@/components/settings/general';
import { Limits } from '@/components/settings/limits';
import { Models } from '@/components/settings/models';
import { Button } from '@/components/ui/button';
import type { Engine, FactoryState } from '@/lib/types';
import { cn } from '@/lib/utils';

export function SettingsView({ state, engines, onCheckEngines, usageLimitsRequest }: {
  state: FactoryState;
  engines: Engine[];
  onCheckEngines: () => Promise<unknown>;
  usageLimitsRequest: number;
}) {
  const { settings } = state;
  const sections: { id: string; title: string; body: ReactNode }[] = [
    { id: 'automation', title: 'Automation', body: <Automation settings={settings} /> },
    { id: 'engines', title: 'Engines', body: <EngineSettings settings={settings} apps={state.apps} engines={engines} onCheckAgain={onCheckEngines} /> },
    { id: 'models', title: 'Models and speed', body: <Models settings={settings} codex={state.fixer?.codex} /> },
    { id: 'limits', title: 'Usage limits', body: <Limits settings={settings} engines={engines} providers={state.fixer?.providers} /> },
    { id: 'feedback', title: 'Feedback', body: <FeedbackSettings state={state} /> },
    { id: 'general', title: 'General', body: <General state={state} /> },
  ];
  const [current, setCurrent] = useState(sections[0].id);
  const scroller = useRef<HTMLDivElement>(null);
  const refs = useRef<Record<string, HTMLElement | null>>({});

  useLayoutEffect(() => {
    if (!usageLimitsRequest) return;
    refs.current.limits?.focus({ preventScroll: true });
    refs.current.limits?.scrollIntoView({ block: 'start' });
    setCurrent('limits');
  }, [usageLimitsRequest]);

  const follow = () => {
    const box = scroller.current!;
    const top = box.getBoundingClientRect().top + 48;
    const passed = sections.filter((s) => (refs.current[s.id]?.getBoundingClientRect().top ?? Infinity) <= top);
    const atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 2;
    setCurrent((atEnd ? sections.at(-1) : passed.at(-1))?.id || sections[0].id);
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="drag border-b px-4 py-2"><h1 className="text-lg font-semibold">Settings</h1></header>
      <div className="flex min-h-0 flex-1">
        <nav aria-label="Settings sections" className="flex w-40 shrink-0 flex-col gap-px border-r p-2">
          {sections.map((s) => (
            <Button key={s.id} variant="ghost" size="sm" aria-current={current === s.id || undefined}
              className={cn('justify-start font-normal', current === s.id && 'bg-accent')}
              onClick={() => {
                refs.current[s.id]?.scrollIntoView({ block: 'start' });
                setCurrent(s.id);
              }}>
              {s.title}
            </Button>
          ))}
        </nav>
        <div ref={scroller} onScroll={follow} className="min-w-0 flex-1 overflow-x-hidden overflow-y-auto">
          <div className="flex max-w-2xl flex-col px-5 pb-10">
            {sections.map((s) => (
              <section key={s.id} ref={(el) => { refs.current[s.id] = el; }} aria-label={s.title} tabIndex={s.id === 'limits' ? -1 : undefined}
                className="flex flex-col border-b py-4 last:border-b-0">
                <h2 className="pb-1 text-lg font-semibold">{s.title}</h2>
                {s.body}
              </section>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
