import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseCast } from '@/lib/cast';
import { ACTION_IDS, ACTIONS, CHECK_IDS, CHECKS, choicesFor, dependants, describeOtherwise, describeSchedule, describeStep, inputIn, newBook, plainOutput, startArgs, suggestStages } from '@/lib/operate';
import { bookToYaml, yamlToBook } from '@/lib/runbookYaml';
import type { Book, BookInput, OperateHost, Schedule, Step } from '@/types/operate';

const INPUTS: BookInput[] = [{ name: 'container', label: 'Container', kind: 'container', default: '' }];

const BOOK: Book = {
  name: 'Restart it',
  description: 'Looks first, then restarts.',
  hosts: ['a', 'b'],
  order: 'together',
  approval: 'required',
  inputs: INPUTS,
  schedule: { days: ['sun', 'wed'], at: '02:30', timeZone: 'Europe/Berlin', monthly: true },
  alert: { rules: ['r1'], cooldown: 45 },
  steps: [
    { check: 'container.unhealthy', with: { name: '{{container}}' }, otherwise: 'finish' },
    { approval: 'May I: really?' },
    { window: { from: '02:00', to: '05:00', timeZone: 'Europe/Berlin' } },
    { do: 'container.restart', with: { name: '{{container}}' }, onFailure: 'continue' },
    { wait: 5 },
    { check: 'metric', with: { metric: 'cpu', op: 'below', value: 80 }, within: 10, otherwise: 'stop' },
  ],
};

describe('runbook steps in words', () => {
  it('says what every action and check does', () => {
    for (const id of ACTION_IDS) assert.match(describeStep({ do: id, with: startArgs(ACTIONS[id].args), onFailure: 'stop' }), /^[A-Z]/, id);
    for (const id of CHECK_IDS) assert.ok(describeStep({ check: id, with: startArgs(CHECKS[id].args), otherwise: 'stop' }).length > 3, id);
  });

  it('names an input by its label', () => {
    assert.equal(describeStep(BOOK.steps[3], INPUTS), 'Restart container ‹Container›');
    assert.equal(describeStep(BOOK.steps[0], INPUTS), '‹Container› is down or unhealthy');
    assert.equal(describeStep(BOOK.steps[5]), 'CPU is below 80%');
  });

  it('says only what is unusual about a failure', () => {
    assert.equal(describeOtherwise(BOOK.steps[0]), 'otherwise done');
    assert.equal(describeOtherwise(BOOK.steps[3]), 'goes on even if this fails');
    assert.equal(describeOtherwise(BOOK.steps[5]), 'for up to 10 minutes');
    assert.equal(describeOtherwise({ do: 'host.restart', with: {}, onFailure: 'stop' }), null);
  });

  it('finds the input a value consists of', () => {
    assert.equal(inputIn('{{ container }}'), 'container');
    assert.equal(inputIn('my-{{container}}'), null);
    assert.equal(inputIn(5), null);
  });
});

describe('schedules in words', () => {
  const at = (days: Schedule['days'], monthly = false) => describeSchedule({ days, at: '04:00', timeZone: 'UTC', monthly }, 'UTC');
  it('has a word for the usual ones', () => {
    assert.equal(at(['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']), 'Every day at 04:00');
    assert.equal(at(['fri', 'mon', 'tue', 'wed', 'thu']), 'Weekdays at 04:00');
    assert.equal(at(['sat', 'sun']), 'Weekends at 04:00');
    assert.equal(at(['sun', 'mon']), 'Every Mon and Sun at 04:00');
    assert.equal(at(['sun'], true), 'The first Sun of the month at 04:00');
  });
  it('names the time zone only when it is another one', () => {
    assert.equal(describeSchedule({ days: ['sun'], at: '04:00', timeZone: 'Europe/Berlin', monthly: false }, 'UTC'), 'Every Sun at 04:00 (Europe/Berlin time)');
  });
});

describe('what commands print', () => {
  it('takes out colours and titles', () => {
    assert.equal(plainOutput('\u001b[32mok\u001b[0m \u001b]0;title\u0007done\u001b(B'), 'ok done');
  });
  it('keeps the last state of a progress line', () => {
    assert.equal(plainOutput('10%\r50%\r100%\r\nready\r\n'), '100%\nready\n');
    assert.equal(plainOutput('10%\r50%\r'), '50%');
  });
});

describe('rollout stages', () => {
  it('starts with one host and loses none', () => {
    for (let n = 0; n <= 25; n++) {
      const hosts = Array.from({ length: n }, (_, i) => `h${i}`);
      const stages = suggestStages(hosts);
      assert.deepEqual(stages.flat(), hosts);
      if (n > 0) assert.equal(stages[0].length, 1);
      assert.ok(stages.every((s) => s.length > 0) && stages.length <= 5);
    }
  });
});

describe('what hosts report', () => {
  const host = (name: string, containers: Array<[string, string, boolean]>): OperateHost => ({
    key: name, id: name, name, online: true, state: 'ready', allow: [], packages: '', terminalUser: '', pools: [{ name: 'tank', health: 'ONLINE' }], scripts: [], docker: true, guest: null,
    containers: containers.map(([n, stack, manage]) => ({ name: n, image: '', running: true, health: '', stack, manage, shell: false })),
  });
  it('offers what may be managed, and says where it is', () => {
    const hosts = [host('web', [['nginx', 'proxy', true], ['vault', '', false]]), host('nas', [['nginx', '', true]])];
    assert.deepEqual(choicesFor('container', hosts), [{ value: 'nginx', hint: 'web and nas' }]);
    assert.deepEqual(choicesFor('stack', hosts.slice(0, 1)), [{ value: 'proxy' }]);
    assert.deepEqual(choicesFor('pool', hosts), [{ value: 'tank', hint: 'web and nas' }]);
    assert.deepEqual(choicesFor('text', hosts), []);
  });
  it('knows what goes down with a node', () => {
    const [node, web, nas] = [host('pve', []), host('web', [['a', '', true], ['b', '', true]]), host('nas', [])];
    web.guest = { vmid: 100, node: 'pve', problem: null };
    assert.deepEqual([...dependants([node, web, nas]).values()], [3, 2, 0]);
  });
});

describe('runbooks as YAML', () => {
  const read = (yaml: string) => {
    const r = yamlToBook(yaml);
    assert.ok('book' in r, 'problem' in r ? r.problem : '');
    return r.book;
  };
  const problem = (yaml: string) => {
    const r = yamlToBook(yaml);
    assert.ok('problem' in r);
    return r.problem;
  };

  it('comes back as it was', () => {
    assert.deepEqual(read(bookToYaml(BOOK)), BOOK);
    const all: Step[] = [...ACTION_IDS.map((id): Step => ({ do: id, with: startArgs(ACTIONS[id].args), onFailure: 'stop' })), ...CHECK_IDS.map((id): Step => ({ check: id, with: startArgs(CHECKS[id].args), otherwise: 'stop' }))];
    assert.deepEqual(read(bookToYaml({ ...newBook(), name: 'All', steps: all })), { ...newBook(), name: 'All', steps: all });
  });

  it('leaves out what is usual', () => {
    assert.equal(bookToYaml({ ...newBook(), name: 'Small', steps: [{ do: 'updates.check', with: {}, onFailure: 'stop' }] }), 'name: Small\nsteps:\n  - do: updates.check\n');
  });

  it('is forgiving about times and days', () => {
    const b = read('name: x\nschedule: { days: [Sunday, mon], at: 4:05, timeZone: UTC }\nsteps: []');
    assert.deepEqual(b.schedule, { days: ['sun', 'mon'], at: '04:05', timeZone: 'UTC', monthly: false });
  });

  it('explains braces without quotes', () => {
    assert.match(problem('name: x\nsteps:\n  - do: container.restart\n    with:\n      name: {{container}}'), /quotes/);
  });

  it('says what is wrong and where', () => {
    assert.match(problem('name: x\nsteps:\n  - do: container.explode'), /^Step 1, do must be one of/);
    assert.match(problem('name: x\nsteps:\n  - wait: 5\n  - with: {}'), /^Step 2 must begin with/);
    assert.match(problem('name: x\nstepz: []'), /"stepz"/);
    assert.match(problem('name: x\nsteps: nope'), /steps must be a list/);
    assert.match(problem('- a\n- b'), /names and values/);
    assert.match(problem('name: "x\nsteps: []'), /^Line \d/);
  });

  it('does not choke on nothing at all', () => {
    assert.deepEqual(read(''), newBook());
  });
});

describe('terminal recordings', () => {
  const file = (...lines: unknown[]) => lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n');
  it('shortens pauses and reads sizes', () => {
    const cast = parseCast(file({ version: 2, width: 100, height: 30 }, [0.5, 'o', '$ '], [60.5, 'o', 'ls\r\n'], [61, 'r', '120x40'], ''));
    assert.deepEqual(cast, {
      cols: 100, rows: 30, duration: 3,
      events: [{ at: 0.5, kind: 'output', text: '$ ' }, { at: 2.5, kind: 'output', text: 'ls\r\n' }, { at: 3, kind: 'size', cols: 120, rows: 40 }],
    });
  });
  it('copes with a cut or strange file', () => {
    assert.equal(parseCast('not a recording'), null);
    assert.equal(parseCast(file({ version: 1 })), null);
    const cast = parseCast(file({ version: 2, width: 9e9, height: -1 }, [1, 'r', 'axb'], [2, 'o'], '[3,"o","cu'));
    assert.deepEqual(cast, { cols: 500, rows: 5, duration: 1, events: [{ at: 1, kind: 'size', cols: 80, rows: 24 }] });
  });
});
