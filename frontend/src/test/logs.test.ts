import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clearField, fieldFilter, fieldValues, onlyValue, searchTerms, splitHits, tokenize, toggleValue } from '@/lib/logQuery';
import { containerLogsPath, describeSource, formatCount, logsPath, mergeLines, metricsAt, prettyJson } from '@/lib/logs';
import { parseSlots } from '@/lib/explorer';
import type { LogLine } from '@/types';

const line = (id: number, message = 'x'): LogLine => ({
  id,
  ts: Math.floor(id / 1000),
  stream: 1,
  level: 'info',
  message,
  host: { id: 'a', name: 'a.lab' },
  source: 'journal',
  unit: 'ssh',
  container: '',
});

describe('log query text', () => {
  it('reads words, phrases, fields and exclusions', () => {
    const tokens = tokenize('timeout "connection refused" level:error,warning -unit:"my unit" -debug');
    assert.deepEqual(
      tokens.map((t) => [t.negate, t.field, t.values]),
      [
        [false, null, ['timeout']],
        [false, null, ['connection refused']],
        [false, 'level', ['error', 'warning']],
        [true, 'unit', ['my unit']],
        [true, null, ['debug']],
      ],
    );
  });

  it('takes an unknown field, a URL or a time as plain words', () => {
    assert.deepEqual(searchTerms('http://nas:8080 12:30 user:root'), ['http://nas:8080', '12:30', 'user:root']);
  });

  it('survives a quote that never closes', () => {
    assert.deepEqual(searchTerms('"half a phrase'), ['half a phrase']);
  });

  it('adds and removes a value without touching the rest', () => {
    let q = toggleValue('timeout', 'host', 'nas01');
    assert.equal(q, 'timeout host:nas01');
    q = toggleValue(q, 'host', 'web server');
    assert.equal(q, 'timeout host:nas01,"web server"');
    q = toggleValue(q, 'host', 'NAS01');
    assert.equal(q, 'timeout host:"web server"');
    q = toggleValue(q, 'host', 'web server');
    assert.equal(q, 'timeout');
  });

  it('never includes and excludes the same value', () => {
    const q = toggleValue('level:info,debug', 'level', 'debug', true);
    assert.deepEqual(fieldValues(q, 'level'), ['info']);
    assert.deepEqual(fieldValues(q, 'level', true), ['debug']);
    assert.equal(toggleValue(q, 'level', 'debug'), 'level:info,debug');
  });

  it('folds repeated fields into one', () => {
    assert.equal(toggleValue('host:a x host:b', 'host', 'c'), 'host:a,b,c x');
  });

  it('narrows to one value and clears a field', () => {
    assert.equal(onlyValue('host:a,b -host:c err', 'host', 'b'), 'host:b err');
    assert.equal(clearField('host:a -host:c err', 'host'), 'err');
  });

  it('reads back what it quotes', () => {
    for (const value of ['plain', 'with space', 'a,b', 'x:y']) {
      assert.deepEqual(fieldValues(fieldFilter('container', value), 'container'), [value]);
    }
  });
});

describe('marking hits', () => {
  it('marks every hit in any case and keeps the text whole', () => {
    const parts = splitHits('Error: no error here', ['error']);
    assert.deepEqual(parts.filter((p) => p.hit).map((p) => p.text), ['Error', 'error']);
    assert.equal(parts.map((p) => p.text).join(''), 'Error: no error here');
  });

  it('prefers the longest of overlapping terms', () => {
    assert.deepEqual(splitHits('timeouts', ['time', 'timeout'])[0], { text: 'timeout', hit: true });
  });

  it('leaves text alone whose lower case has another length', () => {
    assert.deepEqual(splitHits('İstanbul error', ['error']), [{ text: 'İstanbul error', hit: false }]);
  });
});

describe('log helpers', () => {
  it('merges lists newest first, each line once', () => {
    assert.deepEqual(mergeLines([line(3), line(1)], [line(2), line(3)]).map((l) => l.id), [3, 2, 1]);
  });

  it('builds links the pages can read back', () => {
    const url = new URL(containerLogsPath('docker 03', 'nextcloud'), 'http://x');
    assert.equal(url.searchParams.get('q'), 'host:"docker 03" container:nextcloud');
    assert.equal(logsPath(''), '/logs');
    assert.equal(logsPath('a', { range: '6h', from: 1, to: 2 }), '/logs?q=a&from=1&to=2');

    const metrics = new URL(metricsAt('host, one', 1_800_000_000_000), 'http://x');
    assert.deepEqual(parseSlots(metrics.searchParams.get('hosts'))?.filter(Boolean), ['host, one']);
    assert.equal(Number(metrics.searchParams.get('to')) - Number(metrics.searchParams.get('from')), 30 * 60_000);
  });

  it('spreads out JSON objects and nothing else', () => {
    assert.equal(prettyJson('{"a":1}'), '{\n  "a": 1\n}');
    assert.equal(prettyJson('[12:00:01] started'), null);
    assert.equal(prettyJson('42'), null);
  });

  it('shortens counts', () => {
    assert.deepEqual([999, 12_400, 250_000, 3_400_000].map(formatCount), ['999', '12.4k', '250k', '3.4M']);
  });

  it('calls out only sources that need a hand', () => {
    assert.equal(describeSource('journal', 'denied').ok, false);
    assert.equal(describeSource('containers', 'error').ok, false);
    for (const state of ['ok', 'off', 'unavailable'] as const) assert.equal(describeSource('journal', state).ok, true);
  });
});
