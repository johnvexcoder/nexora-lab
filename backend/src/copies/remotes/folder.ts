import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { config } from '../../config';
import type { Remote } from './index';

/** A folder on this machine: a mounted NAS, a USB disk, another drive. */

export const folderConfig = z
  .object({
    path: z
      .string()
      .trim()
      .max(1_000)
      .refine((p) => path.isAbsolute(p), 'must begin with /')
      .transform((p) => path.resolve(p))
      .refine((p) => !`${p}/`.startsWith(`${path.resolve(config.dataDir)}/`), "is where Nexora keeps its own data, so it wouldn't survive anything"),
  })
  .strict();

const WHY: Record<string, string> = {
  ENOENT: "isn't there. Is it mounted, and passed on to Nexora's container?",
  EACCES: `can't be used by Nexora, which runs as user ${process.getuid?.() ?? 1000}.`,
  EPERM: `can't be used by Nexora, which runs as user ${process.getuid?.() ?? 1000}.`,
  EROFS: 'is read-only.',
  ENOSPC: 'is full.',
  EDQUOT: 'is full.',
  ENOTDIR: 'is not a folder.',
};

export function folder({ path: root }: z.output<typeof folderConfig>, name: string): Remote {
  const dir = path.join(root, name);
  const at = (file: string) => path.join(dir, path.basename(file));
  const told = async <T>(work: Promise<T>, where = dir): Promise<T> => {
    try {
      return await work;
    } catch (err) {
      const e = err as NodeJS.ErrnoException;
      throw new Error(WHY[e.code ?? ''] ? `${where} ${WHY[e.code!]}` : e.message, { cause: err });
    }
  };
  return {
    async prepare() {
      // Not made with everything above it: if that is missing, so is the NAS
      await told(fs.stat(root), root);
      await told(fs.mkdir(dir, { mode: 0o700 }).catch((e: NodeJS.ErrnoException) => (e.code === 'EEXIST' ? undefined : Promise.reject(e))));
    },
    list: () =>
      told(
        fs.readdir(dir).then((names) =>
          Promise.all(names.map((n) => fs.stat(at(n)).then(({ size }) => [{ name: n, size }], () => []))).then((all) => all.flat()),
        ),
      ),
    put: (file, from) =>
      told(
        (async () => {
          const part = at(`${file}.part`);
          try {
            await fs.copyFile(from, part);
            const handle = await fs.open(part, 'r+');
            try {
              await handle.sync();
            } finally {
              await handle.close();
            }
            await fs.rename(part, at(file));
          } catch (err) {
            await fs.rm(part, { force: true }).catch(() => undefined);
            throw err;
          }
        })(),
      ),
    get: (file, to) => told(fs.copyFile(at(file), to)),
    remove: (file) => told(fs.rm(at(file), { force: true })),
  };
}

/** Whether a folder is on the disk that Nexora itself is on, and would be lost together with it. */
export async function sameDisk(dir: string): Promise<boolean> {
  try {
    return (await fs.stat(dir)).dev === (await fs.stat(config.dataDir)).dev;
  } catch {
    return false;
  }
}
