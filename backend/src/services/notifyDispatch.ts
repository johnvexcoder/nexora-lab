import { announceSystem } from '../alerts/deliver';
import { config } from '../config';
import { getSmtpConfig, sendEmail, smtpConfigured } from '../security/smtp';
import { fmtTime } from './time';

/**
 * Messages about Nexora itself: logins, changed settings, failed backups. They
 * go to the channels that ask for them. Trouble with hosts and containers is
 * the business of alert rules (src/alerts).
 */
const now = () => `Detected At: ${fmtTime(Date.now())}`;

export const notifyDispatcher = {
  /** Notify when a user logs in to the dashboard. */
  notifyLogin(username: string, ip: string, role: string): void {
    announceSystem('Dashboard Login', `User "${username}" (${role}) logged in to the Dashboard.\nIP: ${ip}\n${now()}`, 'info');
  },

  /** Notify when settings or config are changed in the dashboard. */
  notifySettingsChange(username: string, action: string, details: string): void {
    announceSystem('Dashboard Settings Changed', `User "${username}" ${action}.\n${details}\n${now()}`, 'warning');
  },

  /** Notify when a feature flag or integration is modified. */
  notifyConfigChange(username: string, target: string, details: string): void {
    announceSystem('Configuration Updated', `User "${username}" updated ${target}.\n${details}\n${now()}`, 'warning');
  },

  notifyStorage(title: string, message: string, severity: 'warning' | 'critical'): void {
    announceSystem(title, `${message}\n${now()}`, severity);
  },

  notifySslExpiryWarning(hostname: string, daysLeft: number, expiresAt: string): void {
    announceSystem('SSL Certificate Expiring', `SSL certificate for ${hostname} expires in ${daysLeft} day(s).\nExpiry date: ${expiresAt}\n${now()}`, 'warning');
  },

  notifySslExpiryCritical(hostname: string, daysLeft: number, expiresAt: string): void {
    announceSystem('SSL Certificate Almost Expired', `SSL certificate for ${hostname} expires in ${daysLeft} day(s).\nExpiry date: ${expiresAt}\nRenew immediately.\n${now()}`, 'critical');
  },

  notifyBackupFailure(type: string, error: string): void {
    announceSystem('Backup Failed', `Scheduled ${type} backup failed.\nError: ${error}\n${now()}`, 'critical');
  },

  notifyUptimeKumaDown(monitorName: string, url: string): void {
    announceSystem('Monitor Down', `Uptime Kuma monitor "${monitorName}" is DOWN.\nURL: ${url}\n${now()}`, 'critical');
  },

  notifyUptimeKumaUp(monitorName: string, url: string): void {
    announceSystem('Monitor Up', `Uptime Kuma monitor "${monitorName}" is back UP.\nURL: ${url}\n${now()}`, 'success');
  },

  /** A note from a person, also by email to the people it is for. */
  notifyCustomNoteOrIssue(title: string, message: string, severity: 'info' | 'warning' | 'critical' = 'info', emails: string[] = []): void {
    announceSystem(title, message, severity);
    if (config.mockMode || !smtpConfigured()) return;
    void (async () => {
      for (const to of emails) {
        await sendEmail({ ...getSmtpConfig(), to, subject: `[Nexora Lab] ${title}`, text: message }).catch((err) => {
          console.error('[notify] note email failed:', err instanceof Error ? err.message : err);
        });
      }
    })();
  },
};
