import type { AppInfo } from './types';

export function groupApps(apps: AppInfo[], selectedAppId: string | null = null) {
  const factoryApps: AppInfo[] = [];
  const otherApps: AppInfo[] = [];
  for (const app of apps) {
    if (app.repo?.toLowerCase() === 'joshhatchard/factory-new') {
      if (factoryApps.length === 0 || app.id === selectedAppId) factoryApps[0] = app;
    } else {
      otherApps.push(app);
    }
  }
  return { factoryApps, otherApps };
}
