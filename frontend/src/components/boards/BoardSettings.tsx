import { Plus, Trash2 } from 'lucide-react';
import { FIELD, FIELD_AREA, FormRow, ROW_BUTTON } from '@/components/alerts/parts';
import { Button } from '@/components/ui/Button';
import { Segmented } from '@/components/ui/primitives';
import { renameVariable, unknownVariables } from '@/lib/boards';
import { cn } from '@/lib/utils';
import type { Board, BoardVariable } from '@/types/boards';
import { ContainerSelect, HostSelect, RangeSelect, type Choices } from './pickers';

const NAME = /^[a-z][a-z0-9_]{0,23}$/;

/** What is about the board as a whole. */
export function BoardSettings({ board, choices, onChange }: { board: Board; choices: Choices; onChange: (board: Board, about: string) => void }) {
  const setVariable = (i: number, change: Partial<BoardVariable>) => onChange({ ...board, variables: board.variables.map((v, n) => (n === i ? { ...v, ...change } : v)) }, `variable ${i} ${Object.keys(change).join()}`);
  const missing = unknownVariables(board);

  function add(kind: BoardVariable['kind'], wanted: string = kind) {
    let name = wanted;
    for (let n = 2; board.variables.some((v) => v.name === name); n++) name = `${wanted}${n}`;
    onChange({ ...board, variables: [...board.variables, { name, label: '', kind, default: '' }] }, 'variables');
  }

  return (
    <div className="flex flex-col gap-4">
      <FormRow label="Name">
        <input value={board.name} maxLength={80} onChange={(e) => onChange({ ...board, name: e.target.value }, 'name')} className={FIELD} />
      </FormRow>
      <FormRow label="Description">
        <textarea value={board.description} maxLength={300} rows={2} onChange={(e) => onChange({ ...board, description: e.target.value }, 'description')} className={FIELD_AREA} />
      </FormRow>
      <FormRow label="Time" hint="What charts show until somebody picks something else at the top.">
        <RangeSelect value={board.range} onChange={(range) => range && onChange({ ...board, range }, 'range')} />
      </FormRow>

      <FormRow label="Variables" group hint="One can be picked at the top of the board. Widgets that name it follow.">
        <ul className="flex flex-col gap-2">
          {board.variables.map((v, i) => (
            <li key={i} className="flex flex-col gap-3 rounded-lg border border-surface-border p-2.5">
              <div className="flex items-end gap-2">
                <div className="min-w-0 flex-1">
                  <FormRow label="Name">
                    <VariableName name={v.name} taken={board.variables.filter((_, n) => n !== i).map((o) => o.name)} onRename={(to) => onChange(renameVariable(board, v.name, to), `variable ${i} rename`)} />
                  </FormRow>
                </div>
                <button type="button" className={cn(ROW_BUTTON, 'mb-0.5 hover:text-crit!')} onClick={() => onChange(renameVariable(board, v.name, null), 'variables')} aria-label={`Remove $${v.name}`}>
                  <Trash2 className="size-4" />
                </button>
              </div>
              <FormRow label="Label"><input value={v.label} maxLength={40} onChange={(e) => setVariable(i, { label: e.target.value })} placeholder={v.kind === 'host' ? 'Host' : 'Container'} className={FIELD} /></FormRow>
              <FormRow label="Stands for" group>
                <Segmented label="Stands for" value={v.kind} onValueChange={(kind) => setVariable(i, { kind, default: '' })} options={[{ value: 'host', label: 'A host' }, { value: 'container', label: 'A container' }]} />
              </FormRow>
              <FormRow label="At first" hint={i === 0 ? 'Wallboards always show this one.' : undefined}>
                {v.kind === 'host' ? (
                  <HostSelect value={v.default} onChange={(d) => setVariable(i, { default: d })} choices={choices} none="All hosts" withVariables={false} />
                ) : (
                  <ContainerSelect value={v.default} onChange={(d) => setVariable(i, { default: d })} choices={choices} none="None" withVariables={false} />
                )}
              </FormRow>
            </li>
          ))}
        </ul>
        {missing.map((name) => (
          <p key={name} className="flex items-center justify-between gap-2 rounded-lg border border-warn/30 bg-warn/5 px-2.5 py-1.5 text-xs text-text-secondary">
            <span>A widget uses ${name}, but there is none.</span>
            {NAME.test(name) && board.variables.length < 4 && <Button variant="outline" size="xs" onClick={() => add('host', name)}>Add it</Button>}
          </p>
        ))}
        {board.variables.length < 4 && (
          <Button variant="outline" size="sm" icon={<Plus />} className="self-start" onClick={() => add(board.variables.some((v) => v.kind === 'host') ? 'container' : 'host')}>
            Add a variable
          </Button>
        )}
      </FormRow>
    </div>
  );
}

/** Typing goes on while the name is not one yet; the board follows once it is. */
function VariableName({ name, taken, onRename }: { name: string; taken: string[]; onRename: (to: string) => void }) {
  return (
    <span className="relative block">
      <span className="pointer-events-none absolute inset-y-0 left-2.5 flex items-center text-[13px] text-text-muted" aria-hidden="true">$</span>
      <input
        key={name}
        defaultValue={name}
        maxLength={24}
        spellCheck={false}
        autoCapitalize="off"
        aria-label="Name of the variable"
        className={cn(FIELD, 'pl-5!')}
        onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
        onBlur={(e) => {
          const next = e.target.value.trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_');
          if (next !== name && NAME.test(next) && !taken.includes(next)) onRename(next);
          else e.target.value = name;
        }}
      />
    </span>
  );
}
