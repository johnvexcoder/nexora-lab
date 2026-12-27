import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { agentSetups, TOKEN_PLACE } from '@/lib/agents';
import { notificationPath } from '@/lib/alerts';
import { compactCount, dayInWords, grouped, withEvent } from '@/lib/copilot';
import { parseMarkdown } from '@/lib/markdown';
import type { Notification } from '@/types';
import type { AnswerPart, ChatEvent } from '@/types/ai';

const after = (...events: ChatEvent[]) => events.reduce<AnswerPart[]>(withEvent, []);
const tool = (id: string): ChatEvent => ({ type: 'tool', id, name: 'list_hosts', title: 'Hosts', about: '' });

describe('an answer that comes in', () => {
  it('joins text, and starts anew after a lookup', () => {
    const parts = after({ type: 'text', delta: 'Let me ' }, { type: 'text', delta: 'look.' }, tool('1'), { type: 'tool-done', id: '1', error: false }, { type: 'text', delta: 'All fine.' });
    assert.deepEqual(parts.map((p) => (p.type === 'text' ? p.text : p.running)), ['Let me look.', false, 'All fine.']);
  });

  it('knows which of several lookups is done, and what it suggested', () => {
    const parts = after(tool('1'), tool('2'), { type: 'tool-done', id: '2', error: true, suggestion: 's1' });
    assert.deepEqual(parts.map((p) => p.type === 'tool' && [p.id, p.running, p.error, p.suggestion]), [['1', true, false, undefined], ['2', false, true, 's1']]);
  });

  it('does not change what is there already', () => {
    const before = after({ type: 'text', delta: 'a' });
    withEvent(before, { type: 'text', delta: 'b' });
    assert.deepEqual(before, [{ type: 'text', text: 'a' }]);
  });

  it('shows lookups that follow one another as one', () => {
    const groups = grouped(after(tool('1'), { type: 'text', delta: ' \n' }, tool('2'), { type: 'text', delta: 'Done' }, tool('3')));
    assert.deepEqual(groups.map((g) => (g.kind === 'text' ? g.text : g.tools.length)), [2, 'Done', 1]);
  });
});

describe('tables in an answer', () => {
  it('reads heads, sides and cells', () => {
    assert.deepEqual(parseMarkdown('| Host | CPU |\n|---|--:|\n| nas01 | 12 % |\n| pve0 |'), [{ kind: 'table', head: [['Host'], ['CPU']], right: [false, true], rows: [[['nas01'], ['12 %']], [['pve0'], []]] }]);
  });

  it('leaves a line with a bar in it alone', () => {
    assert.equal(parseMarkdown('ps aux | grep plex')[0]?.kind, 'paragraph');
  });
});

describe('connecting an agent', () => {
  const url = 'https://nexora.lab/api/mcp';

  it('names the address in every way, and the token when there is one', () => {
    for (const a of agentSetups(url)) {
      const text = JSON.stringify(a.steps);
      assert.ok(text.includes(url), a.name);
      assert.ok(text.includes(TOKEN_PLACE), a.name);
    }
    for (const a of agentSetups(url, 'nxr_real')) {
      const text = JSON.stringify(a.steps);
      assert.ok(text.includes('nxr_real') && !text.includes(TOKEN_PLACE), a.name);
    }
  });

  it('gives JSON that can be pasted', () => {
    const code = agentSetups(url).find((a) => a.id === 'opencode')!.steps.at(-1)!.code!;
    assert.equal(JSON.parse(code).mcp.servers.nexora.url, url);
  });
});

describe('words for numbers and days', () => {
  it('shortens counts', () => assert.deepEqual([12, 1234, 2_500_000].map(compactCount), ['12', '1.2K', '2.5M']));
  it('names the day it says, in every time zone', () => {
    assert.equal(dayInWords('2026-12-28'), 'Monday, December 28, 2026');
    assert.equal(dayInWords('soon'), 'soon');
  });
  it('leads from a notification to what it is about', () => {
    const n = (id: string) => notificationPath({ id } as Notification);
    assert.equal(n('ntf-digest-2026-12-28'), '/digest/2026-12-28');
    assert.equal(n('ntf-ai-1'), '/runbooks?tab=suggestions');
  });
});
