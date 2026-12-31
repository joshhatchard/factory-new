import type { AppInfo } from './types';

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
