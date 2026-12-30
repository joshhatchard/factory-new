import type { AppInfo } from './types';

export function groupApps(apps: AppInfo[]) {
  const factoryApps: AppInfo[] = [];
  const otherApps: AppInfo[] = [];
  for (const app of apps) {
    const group = app.repo?.toLowerCase() === 'joshhatchard/factory-new' ? factoryApps : otherApps;
    group.push(app);
  }
  return { factoryApps, otherApps };
}
