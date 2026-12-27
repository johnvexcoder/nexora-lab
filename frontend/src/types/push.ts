import type { AlertSeverity } from './alerts';

export interface PushWishes {
  minSeverity: AlertSeverity;
  approvals: boolean;
}

export interface PushDevice {
  id: string;
  label: string;
  wishes: PushWishes;
  createdAt: number;
  lastSentAt: number | null;
  error: string | null;
  mark: string;
}

export interface PushState {
  /** What a browser needs to subscribe. Null in the demo. */
  key: string | null;
  devices: PushDevice[];
  demo: boolean;
}
