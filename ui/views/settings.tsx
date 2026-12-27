import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';

export function SettingsView() {
  return (
    <div className="flex min-w-0 flex-1 flex-col">
      <header className="drag border-b px-4 py-2"><h1 className="font-semibold">Settings</h1></header>
      <Empty>
        <EmptyHeader>
          <EmptyTitle>Settings are not rebuilt yet</EmptyTitle>
          <EmptyDescription>Auto-approve, auto-merge and pause are in the sidebar.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    </div>
  );
}
