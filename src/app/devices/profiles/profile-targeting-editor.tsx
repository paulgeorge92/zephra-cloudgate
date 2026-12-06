import { Plus, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import { loadProfileTargeting, profileTargetingFields, profileTargetingSource, type ProfileTargetingDraft } from '@/lib/device-profile-targeting';
import { parseWirefilter } from '@/lib/wirefilter-syntax';
import type { WirefilterBlock, WirefilterCondition } from '@/lib/wirefilter.util';
import { ProfilePick, ProfileTargeting } from './profile-ui';

const fields = profileTargetingFields.map(field => ({ value: field.wf_string, label: field.ui_string }));
const operators = [{ value: '==', label: 'is' }, { value: 'in', label: 'is in' }];
const emptyCondition = (): WirefilterCondition => ({ field: fields[0].value, operator: '==', value: '' });

export function ProfileTargetingEditor({ draft, onChange }: { draft: ProfileTargetingDraft; onChange: (value: ProfileTargetingDraft) => void }) {
  const [error, setError] = useState('');

  function update(next: ProfileTargetingDraft) {
    setError('');
    onChange(next);
  }

  function changeMode() {
    try {
      if (draft.mode === 'visual') {
        update({ mode: 'wirefilter', source: profileTargetingSource(draft) });
        return;
      }
      const next = loadProfileTargeting(draft.source);
      if (next.mode === 'visual') update(next);
      else setError('This expression needs Advanced Wirefilter to preserve its targeting logic.');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Complete the targeting conditions before switching editors.');
    }
  }

  function changeBlocks(blocks: WirefilterBlock[]) {
    update({ mode: 'visual', blocks, edited: true });
  }

  const raw = draft.mode === 'wirefilter' ? draft.source ?? '' : '';
  const parsed = parseWirefilter(raw);
  return <div id="profile-targeting-editor" className="scroll-mt-4 space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-sm font-semibold text-slate-100">Targeting conditions</h3>
      <button type="button" className="btn-ghost text-xs" onClick={changeMode}>{draft.mode === 'visual' ? 'Advanced Wirefilter' : 'Use visual builder'}</button>
    </div>
    {draft.mode === 'wirefilter' ? <>
      <label className="block text-sm text-slate-300">Match expression
        <textarea className="input-glass mt-1 resize-y font-mono" rows={3} maxLength={10_000} spellCheck={false}
          value={raw} onChange={event => update({ mode: 'wirefilter', source: event.target.value })} /></label>
      {parsed && parsed.kind !== 'raw' && <ProfileTargeting expression={raw} />}
    </> : <>
      {draft.blocks.map((block, groupIndex) => <div key={groupIndex} className="space-y-3">
        {groupIndex > 0 && <span className="inline-block rounded-md bg-blue-500/15 px-2 py-1 text-xs font-semibold text-blue-300">OR</span>}
        <div role="group" aria-label={`Targeting group ${groupIndex + 1}`} className="space-y-4 rounded-xl border border-white/10 p-3 sm:p-4">
          {block.conditions.map((condition, rowIndex) => <div key={rowIndex} className="space-y-2">
            {rowIndex > 0 && <span className="inline-block rounded-md bg-blue-500/15 px-2 py-1 text-xs font-semibold text-blue-300">AND</span>}
            <TargetingCondition condition={condition} groupIndex={groupIndex} rowIndex={rowIndex}
              update={next => changeBlocks(draft.blocks.map((item, index) => index === groupIndex
                ? { conditions: item.conditions.map((field, row) => row === rowIndex ? next : field) } : item))}
              remove={() => changeBlocks(draft.blocks.flatMap((item, index) => {
                if (index !== groupIndex) return [item];
                const conditions = item.conditions.filter((_, row) => row !== rowIndex);
                return conditions.length ? [{ conditions }] : [];
              }))} />
          </div>)}
          <button type="button" className="inline-flex items-center gap-2 text-sm font-medium text-blue-300 hover:text-white"
            onClick={() => changeBlocks(draft.blocks.map((item, index) => index === groupIndex
              ? { conditions: [...item.conditions, emptyCondition()] } : item))}>
            <Plus aria-hidden className="h-4 w-4" /> Add AND condition
          </button>
        </div>
      </div>)}
      <button type="button" className="btn-ghost inline-flex items-center gap-2 text-sm"
        onClick={() => changeBlocks([...draft.blocks, { conditions: [emptyCondition()] }])}>
        <Plus aria-hidden className="h-4 w-4" /> {draft.blocks.length ? 'Add OR group' : 'Add condition'}
      </button>
    </>}
    {error && <p role="alert" className="text-sm text-amber-200">{error}</p>}
  </div>;
}

function TargetingCondition({ condition, groupIndex, rowIndex, update, remove }: {
  condition: WirefilterCondition; groupIndex: number; rowIndex: number; update: (next: WirefilterCondition) => void; remove: () => void;
}) {
  const id = `profile-targeting-${groupIndex + 1}-${rowIndex + 1}`;
  const label = `Condition ${rowIndex + 1}`;
  const multi = condition.operator === 'in';
  const values = Array.isArray(condition.value) ? condition.value : [condition.value];
  const emails = condition.field === 'identity.email' || condition.field === 'identity.groups.email';

  return <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_minmax(0,1fr)_44px] items-start gap-3 rounded-xl border border-white/8 bg-black/15 p-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,0.65fr)_minmax(0,1.55fr)_44px]">
    <div className="min-w-0">
      <label htmlFor={`${id}-field`} className="mb-1 block text-xs text-slate-400"><span className="sr-only">{label} </span>Selector</label>
      <ProfilePick id={`${id}-field`} value={condition.field} items={fields} onChange={field => update({ field, operator: condition.operator, value: '' })} />
    </div>
    <div className="min-w-0">
      <label htmlFor={`${id}-operator`} className="mb-1 block text-xs text-slate-400"><span className="sr-only">{label} </span>Operator</label>
      <ProfilePick id={`${id}-operator`} value={condition.operator} items={operators}
        onChange={operator => update({ ...condition, operator, value: values.length === 1 ? values[0] : '' })} />
    </div>
    <div className="col-span-3 row-start-2 min-w-0 space-y-2 lg:col-span-1 lg:row-start-auto">
      <p className="text-xs text-slate-400">{multi ? 'Values' : 'Value'}</p>
      {values.map((value, index) => <div key={index} className="flex items-center gap-2">
        <input aria-label={`${label} value${multi ? ` ${index + 1}` : ''}`} className="input-glass min-w-0 flex-1" value={value} inputMode={emails ? 'email' : 'text'}
          placeholder={emails ? 'user@example.com' : undefined} onChange={event => update({ ...condition,
            value: multi ? values.map((value, item) => item === index ? event.target.value : value) : event.target.value,
          })} />
        {multi && values.length > 1 && <button type="button" aria-label={`Remove ${label.toLowerCase()} value ${index + 1}`} className="rounded-md p-2 text-slate-400 hover:bg-red-500/10 hover:text-red-300"
          onClick={() => update({ ...condition, value: values.filter((_, item) => item !== index) })}><X aria-hidden className="h-4 w-4" /></button>}
      </div>)}
      {multi && <button type="button" className="inline-flex items-center gap-1 text-xs font-medium text-blue-300 hover:text-white"
        onClick={() => update({ ...condition, value: [...values, ''] })}><Plus aria-hidden className="h-3.5 w-3.5" /> Add value</button>}
    </div>
    <button type="button" aria-label={`Remove ${label.toLowerCase()}`} className="col-start-3 row-start-1 mt-5 grid h-11 w-11 place-items-center rounded-lg border border-white/10 text-slate-400 hover:border-red-400/20 hover:text-red-300 lg:col-start-4"
      onClick={remove}><Trash2 aria-hidden className="h-4 w-4" /></button>
  </div>;
}
