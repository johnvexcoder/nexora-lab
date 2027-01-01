export type StorageKind = 'folder' | 's3' | 'webdav' | 'sftp';

export interface CopyPlan {
  everySeconds: number;
  keep: { allHours: number; days: number; most: number };
  testDays: number;
}

export interface CopyStorage {
  id: string;
  name: string;
  kind: StorageKind;
  config: Record<string, string | number>;
  secretFields: string[];
  plan: CopyPlan;
  enabled: boolean;
  busy: 'copy' | 'test' | null;
  /** SFTP: the fingerprint of the server's key. */
  hostKey?: string;
  createdAt: number;
  state: {
    okAt?: number;
    error?: string;
    count?: number;
    bytes?: number;
    oldestAt?: number;
    newestAt?: number;
    testedAt?: number;
    testError?: string;
    sameDisk?: boolean;
  };
}

export interface CopySizes {
  database: number;
  full: number;
  change: number | null;
  tookMs: number;
}

export interface Heartbeat {
  set: boolean;
  host: string | null;
  okAt: number | null;
  error: string | null;
}

export interface CopiesResponse {
  storages: CopyStorage[];
  sizes: CopySizes | null;
  recoveryAt: number | null;
  heartbeat: Heartbeat;
}

export interface StorageInput {
  name: string;
  kind: StorageKind;
  enabled: boolean;
  config: Record<string, string | number>;
  secrets: Record<string, string>;
  plan: CopyPlan;
}
