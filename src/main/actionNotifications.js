const fs = require('node:fs');
const path = require('node:path');

const validId = (id) => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id);
const validNumber = (number) => Number.isSafeInteger(number) && number > 0;
// Only these interrupt. Other holds stay visible, and alert if they stall.
const ALERT_KINDS = new Set(['remove-secret', 'approve-impact', 'inspect-impact', 'repair-exhausted', 'factory-blocked', 'stalled']);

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
        if (!this.delivered) this.onError(`Factory could not read its action alert receipts (${this.file}), so alerts are off until it is fixed or deleted: ${error.message}`);
      }
    }
    if (!this.delivered || this.delivered.has(id)) return false;
    this.delivered.add(id);
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(`${this.file}.tmp`, JSON.stringify([...this.delivered]), { mode: 0o600 });
      fs.renameSync(`${this.file}.tmp`, this.file);
      return true;
    } catch (error) {
      this.onError(`Factory could not save its action alert receipt, so this alert was not shown: ${error.message}`);
      return false;
    }
  }

  publish(action) {
    // A Factory-wide block belongs to no ticket.
    const general = action?.kind === 'factory-blocked' && action.ticket == null;
    if (this.platform !== 'darwin' || !validId(action?.id) || !ALERT_KINDS.has(action.kind)
        || (!general && (!validNumber(action.ticket) || !action.appId || !action.repo))
        || (action.pr != null && !validNumber(action.pr))
        || typeof action.request !== 'string' || !action.request.trim() || !this.reserve(action.id)) return;
    try { this.app.dock?.bounce('informational'); }
    catch (error) { this.onError(`Factory could not bounce the Dock icon: ${error.message}`); }
    try {
      if (!this.Notification?.isSupported()) return;
      const { appId, ticket, pr, repo } = action;
      const reference = general ? 'Factory' : `${repo} #${ticket}${pr ? `, PR #${pr}` : ''}`;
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
    } catch (error) {
      this.onError(`Factory could not show an action notification: ${error.message}`);
    }
  }

  poll(apps, memory, factoryAlert = null) {
    if (factoryAlert) this.publish(factoryAlert);
    for (const [key, entry] of Object.entries(memory)) {
      if (entry.cancelled || entry.cancelRequested || entry.outcomeRecorded || entry.pullClosed) continue;
      for (const action of [entry.actionRequired, entry.stallAlert]) {
        if (!action || key !== `${action.repo}#${action.ticket}`
            || !apps.some((app) => app.id === action.appId && app.repo === action.repo)) continue;
        this.publish(action);
      }
    }
  }
}

module.exports = { ActionNotifications, ALERT_KINDS };
