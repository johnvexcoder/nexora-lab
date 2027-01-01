import { z } from 'zod';

export const httpUrl = z
  .string()
  .trim()
  .max(2_000)
  .refine((v) => {
    try {
      const u = new URL(v);
      return (u.protocol === 'http:' || u.protocol === 'https:') && !u.username && !u.password && !u.search && !u.hash;
    } catch {
      return false;
    }
  }, 'must be a full address like https://nas.lan:5006');

/* The answers of S3 and WebDAV are XML, of which a few elements without attributes matter here. */

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const plain = (text: string) =>
  text.replace(/&(?:#(\d+)|#x([0-9a-f]+)|(\w+));/gi, (all, dec?: string, hex?: string, word?: string) =>
    word ? (ENTITIES[word] ?? all) : String.fromCodePoint(Math.min(0x10ffff, dec ? Number(dec) : parseInt(hex!, 16))),
  );

/** What is in every element of this name, whatever its namespace is called. */
export const tags = (xml: string, name: string): string[] => [...xml.matchAll(new RegExp(`<(?:[\\w-]+:)?${name}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w-]+:)?${name}>`, 'g'))].map((m) => m[1]);
export const tag = (xml: string, name: string): string | undefined => {
  const [first] = tags(xml, name);
  return first === undefined ? undefined : plain(first).trim();
};
