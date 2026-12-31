import type { AppInfo, FactoryState } from './types';

export function groupApps(apps: AppInfo[]) {
  const factoryApps: AppInfo[] = [];
  const otherApps: AppInfo[] = [];
  for (const app of apps) {
    if (app.isFactory) {
      factoryApps.push(app);
    } else {
      otherApps.push(app);
    }
  }
  return { factoryApps, otherApps };
}

export function ticketWorkStatus({ settings, fixer }: Pick<FactoryState, 'settings' | 'fixer'>) {
  if (settings.fixerPaused) return 'Paused';
  return fixer && (fixer.jobs.length || fixer.processingTicket) ? 'Active' : 'Idle';
}

export function updateStatusText({ wait, message }: NonNullable<FactoryState['updater']>) {
  return wait ? `${wait.headline} ${wait.detail}` : message;
}
