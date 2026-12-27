import crypto from 'node:crypto';
import { simulated } from '../alerts/store';
import { getDb } from '../db/database';
import { aboutCall, suggestionIn, titleOf } from './copilot';
import type { Message } from './providers/types';

/** Conversations with the copilot. Everybody sees only their own. */

const KEEP_MS = 90 * 86_400_000;
const MAX_PER_USER = 100;
/** Beyond this a conversation costs more than it helps, and small models lose the beginning. */
export const MAX_CHAT_CHARS = 1_500_000;

interface Row {
  id: string;
  user_id: string;
  title: string;
  messages: string;
  created_at: number;
  updated_at: number;
}

export interface Chat {
  id: string;
  title: string;
  messages: Message[];
  size: number;
  updatedAt: number;
}

export function listChats(userId: string): Array<{ id: string; title: string; updatedAt: number }> {
  return getDb().prepare('SELECT id, title, updated_at AS updatedAt FROM ai_chats WHERE user_id = ? AND simulated = ? ORDER BY updated_at DESC LIMIT 100').all(userId, simulated()) as Array<{ id: string; title: string; updatedAt: number }>;
}

export function getChat(id: string, userId: string): Chat | null {
  const row = getDb().prepare('SELECT * FROM ai_chats WHERE id = ? AND user_id = ? AND simulated = ?').get(id, userId, simulated()) as Row | undefined;
  return row ? { id: row.id, title: row.title, messages: JSON.parse(row.messages) as Message[], size: row.messages.length, updatedAt: row.updated_at } : null;
}

export function saveChat(id: string | null, userId: string, messages: Message[], now = Date.now()): string {
  const db = getDb();
  const json = JSON.stringify(messages);
  if (id && db.prepare('UPDATE ai_chats SET messages = ?, updated_at = ? WHERE id = ? AND user_id = ?').run(json, now, id, userId).changes > 0) return id;
  const first = messages.find((m) => m.role === 'user') as { text: string } | undefined;
  const title = (first?.text ?? 'Conversation').replace(/\s+/g, ' ').trim();
  const made = crypto.randomUUID();
  db.prepare('INSERT INTO ai_chats (id, user_id, title, messages, created_at, updated_at, simulated) VALUES (?, ?, ?, ?, ?, ?, ?)').run(made, userId, title.length > 80 ? `${title.slice(0, 79)}…` : title, json, now, now, simulated());
  db.prepare('DELETE FROM ai_chats WHERE updated_at < ? OR (user_id = ? AND id NOT IN (SELECT id FROM ai_chats WHERE user_id = ? ORDER BY updated_at DESC LIMIT ?))').run(now - KEEP_MS, userId, userId, MAX_PER_USER);
  return made;
}

export const deleteChat = (id: string, userId: string): boolean => getDb().prepare('DELETE FROM ai_chats WHERE id = ? AND user_id = ?').run(id, userId).changes > 0;

export type ShownMessage =
  | { role: 'user'; text: string }
  | { role: 'assistant'; parts: Array<{ type: 'text'; text: string } | { type: 'tool'; id: string; name: string; title: string; about: string; error: boolean; suggestion?: string }> };

/** What people see: one answer per question, with the lookups in between. */
export function showMessages(messages: Message[]): ShownMessage[] {
  const shown: ShownMessage[] = [];
  const results = new Map(messages.flatMap((m) => (m.role === 'tools' ? m.results.map((r) => [r.id, r] as const) : [])));
  for (const m of messages) {
    if (m.role === 'user') shown.push({ role: 'user', text: m.text });
    if (m.role !== 'assistant') continue;
    let last = shown.at(-1);
    if (last?.role !== 'assistant') shown.push((last = { role: 'assistant', parts: [] }));
    if (m.text) last.parts.push({ type: 'text', text: m.text });
    for (const c of m.calls) {
      const r = results.get(c.id);
      const suggestion = r && suggestionIn(c.name, r.text, r.error);
      last.parts.push({ type: 'tool', id: c.id, name: c.name, title: titleOf(c.name), about: aboutCall(c.name, c.args), error: r?.error ?? true, ...(suggestion && { suggestion }) });
    }
  }
  return shown;
}
