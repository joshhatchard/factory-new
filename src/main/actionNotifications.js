const fs = require('node:fs');
const path = require('node:path');

const validId = (id) => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id);
const validNumber = (number) => Number.isSafeInteger(number) && number > 0;

class ActionNotifications {
  constructor({ app, Notification, dataDir, platform = process.platform, navigate, onError = () => {} }) {
    this.app = app;
    this.Notification = Notification;
    this.file = path.join(dataDir, 'action-alerts.json');
    this.platform = platform;
    this.navigate = navigate;
    this.onError = onError;
    this.active = new Set();
  }

  reserve(id) {
    if (this.delivered === undefined) {
      try {
        const ids = JSON.parse(fs.readFileSync(this.file, 'utf8'));
        if (!Array.isArray(ids) || !ids.every(validId)) throw new Error('Invalid alert receipts');
        this.delivered = new Set(ids);
      } catch (error) {
        this.delivered = error.code === 'ENOENT' ? new Set() : null;
        if (!this.delivered) this.onError('Factory could not read its action alert receipts.');
      }
    }
    if (!this.delivered || this.delivered.has(id)) return false;
    this.delivered.add(id);
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(`${this.file}.tmp`, JSON.stringify([...this.delivered]), { mode: 0o600 });
      fs.renameSync(`${this.file}.tmp`, this.file);
      return true;
    } catch {
      this.onError('Factory could not save its action alert receipt.');
      return false;
    }
  }

  publish(action) {
    if (this.platform !== 'darwin' || !validId(action?.id) || !validNumber(action.ticket)
        || (action.pr != null && !validNumber(action.pr)) || !action.appId || !action.repo
        || typeof action.request !== 'string' || !action.request.trim() || !this.reserve(action.id)) return;
    try { this.app.dock?.bounce('informational'); }
    catch { this.onError('Factory could not bounce the Dock icon.'); }
    try {
      if (!this.Notification?.isSupported()) return;
      const { appId, ticket, pr, repo } = action;
      const reference = `${repo} #${ticket}${pr ? `, PR #${pr}` : ''}`;
      const notice = new this.Notification({
        title: action.kind === 'approve-impact' ? 'Factory needs your acknowledgement' : 'Factory needs your help',
        body: `${reference}\n${action.request}`,
        silent: false,
      });
      const release = () => this.active.delete(notice);
      notice.once('click', () => {
        release();
        this.navigate({ appId, ticket, pr, repo });
      });
      notice.once('close', release);
      notice.once('failed', release);
      this.active.add(notice);
      try { notice.show(); } catch (error) { release(); throw error; }
    } catch {
      this.onError('Factory could not show an action notification.');
    }
  }

  poll(apps, memory) {
    for (const [key, entry] of Object.entries(memory)) {
      const action = entry.actionRequired;
      if (!action || entry.cancelled || entry.cancelRequested || entry.outcomeRecorded || entry.pullClosed
          || key !== `${action.repo}#${action.ticket}`
          || !apps.some((app) => app.id === action.appId && app.repo === action.repo)) continue;
      this.publish(action);
    }
  }
}

module.exports = { ActionNotifications };
