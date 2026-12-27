import { z } from 'zod';
import { broadcastLines } from './tail';
import { insertLines, noteHost } from './store';

/**
 * One log batch from an agent, over HTTP or the stream:
 *
 *   { hostId, streams: [{source, unit?, container?, image?, project?, service?}],
 *     entries: [[stream index, unix microseconds, syslog severity, message]],
 *     status: { journal, containers } }
 *
 * Answers 422, not 400, to a batch it can't read: agents take 400 and 404 to
 * mean a Core without log support, and 422 to mean "skip this one".
 */

const name = (max: number) => z.string().max(max).default('');

const LogBatchSchema = z.object({
  hostId: z.string().min(1).max(128),
  streams: z
    .array(
      z.object({
        source: z.enum(['journal', 'container']),
        unit: name(256),
        container: name(256),
        image: name(512),
        project: name(256),
        service: name(256),
      }),
    )
    .max(1_000),
  entries: z.array(z.tuple([z.number().int().min(0), z.number().int().positive().max(Number.MAX_SAFE_INTEGER), z.number().int().min(0).max(7), z.string()])).max(1_000),
  status: z.record(z.string().max(32), z.string().max(32)).default({}),
});

export function ingestLogs(agent: Record<string, unknown>, payload: unknown): { status: number; body: Record<string, unknown> } {
  const parsed = LogBatchSchema.safeParse(payload);
  if (!parsed.success) return { status: 422, body: { error: 'invalid_payload', details: parsed.error.issues.slice(0, 5) } };
  const { hostId, streams, entries, status } = parsed.data;
  if (hostId !== String(agent.host_id)) return { status: 403, body: { error: 'agent_identity_mismatch' } };
  if (entries.some(([stream]) => stream >= streams.length)) return { status: 422, body: { error: 'invalid_payload', details: 'entry without a stream' } };

  noteHost(hostId, String(agent.host_name || hostId), status);
  const result = insertLines(hostId, streams, entries);
  broadcastLines(result.lines);
  return { status: 200, body: { ok: true, accepted: result.lines.length, duplicates: result.duplicates, expired: result.expired } };
}
