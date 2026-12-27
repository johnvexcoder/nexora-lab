import { getDb } from '../db/database';
import { revokeAllSessionsForUser } from './session';

/**
 * Everything that was let in for somebody goes: sessions, API tokens and
 * devices that get notifications. For when an account may have been in other
 * hands, or is not to come in any more.
 */
export function endAccess(userId: string, keepSession?: string): { sessions: number; tokens: number; devices: number } {
  const db = getDb();
  return {
    sessions: revokeAllSessionsForUser(userId, keepSession),
    tokens: db.prepare('DELETE FROM api_tokens WHERE user_id = ?').run(userId).changes,
    devices: db.prepare('DELETE FROM push_devices WHERE user_id = ?').run(userId).changes,
  };
}

export const inShort = (e: ReturnType<typeof endAccess>): string => `ended: ${e.sessions} sessions, ${e.tokens} API tokens, ${e.devices} devices`;
