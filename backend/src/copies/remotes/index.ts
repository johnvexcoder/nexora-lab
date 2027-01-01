import { z } from 'zod';
import { folder, folderConfig } from './folder';
import { s3, s3Config, s3Secrets } from './s3';
import { sftp, sftpConfig, sftpSecrets } from './sftp';
import { webdav, webdavConfig, webdavSecrets } from './webdav';

/** Where copies can go, and what each kind of place needs to be told. */

export interface Item {
  name: string;
  size: number;
}

/** A place for files, in a folder of its own for this Nexora. Every method throws an error that a person can read. */
export interface Remote {
  /** Makes the folder. Only done when somebody sets it up: a folder that is gone later means that something is wrong. */
  prepare(): Promise<void>;
  list(): Promise<Item[]>;
  /** Resolves when the whole file is there under this name, and never leaves half of one under it. */
  put(name: string, file: string): Promise<void>;
  get(name: string, to: string): Promise<void>;
  remove(name: string): Promise<void>;
}

export type Config = Record<string, unknown>;
export type Secrets = Record<string, string>;

/** What is known about a kind: how to check what was entered, and how to use it after that. */
const kind = <C extends z.ZodType<Config>, S extends z.ZodType<Secrets>>(config: C, secrets: S, open: (config: z.output<C>, secrets: z.output<S>, folder: string) => Remote) => ({
  config,
  secrets,
  open: (given: Config, login: Secrets, name: string): Remote => open(config.parse(given), secrets.parse(login), name),
});

const NEEDS = {
  folder: kind(folderConfig, z.object({}).strict(), (c, _, name) => folder(c, name)),
  s3: kind(s3Config, s3Secrets, s3),
  webdav: kind(webdavConfig, webdavSecrets, webdav),
  sftp: kind(sftpConfig, sftpSecrets, sftp),
};
export type StorageKind = keyof typeof NEEDS;
export const STORAGE_KINDS = Object.keys(NEEDS) as [StorageKind, ...StorageKind[]];

/** What to store, or what is wrong with it. */
export function checkConfig(kind: StorageKind, given: { config: unknown; secrets: unknown }): { config: Config; secrets: Secrets; problems: string[] } {
  const config = NEEDS[kind].config.safeParse(given.config);
  const secrets = NEEDS[kind].secrets.safeParse(given.secrets);
  const problems = [config, secrets].flatMap((r) => (r.success ? [] : r.error.issues.map((i) => `${i.path.join('.') || kind}: ${i.message}`)));
  return { config: config.success ? config.data : {}, secrets: secrets.success ? secrets.data : {}, problems };
}

export function openRemote(kind: StorageKind, config: Config, secrets: Secrets, lab: string): Remote {
  const { problems } = checkConfig(kind, { config, secrets });
  if (problems.length > 0) throw new Error(problems.join('; '));
  return NEEDS[kind].open(config, secrets, `nexora-${lab}`);
}
