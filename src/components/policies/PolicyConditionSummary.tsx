import { accessSelector, selectorParameters } from '@shared/access-selectors';
import type { AccessCondition } from '@shared/types';
import { selectorOptions, type PolicySelectorOptions } from './usePolicySelectorOptions';

export default function PolicyConditionSummary({ condition, options }: { condition: AccessCondition; options: PolicySelectorOptions }) {
  const entries = Object.entries(selectorParameters(condition) ?? {});
  if (!entries.length) return <p className="break-all font-mono text-xs">{JSON.stringify(condition)}</p>;
  return entries.map(([key, value]) => {
    const selector = accessSelector(key);
    const fields = Object.entries(selectorParameters(value) ?? {});
    return (
      <div key={key} className="min-w-0 space-y-1">
        <p className="break-words text-sm font-semibold text-slate-200">{selector?.label ?? key}</p>
        {!fields.length && value && typeof value === 'object' && !Array.isArray(value) ? (
          selector?.hint && <p className="text-xs text-slate-400">{selector.hint}</p>
        ) : !fields.length ? (
          <p className="break-all text-xs text-slate-400">{JSON.stringify(value)}</p>
        ) : (
          <dl className="space-y-0.5 text-xs text-slate-400">
            {fields.map(([name, item]) => {
              const field = selector?.fields.find(definition => definition.key === name);
              const text = typeof item === 'string' ? (field && selectorOptions(field, options).find(option => option.id === item)?.name || item) : JSON.stringify(item);
              return <div key={name} className="flex flex-wrap gap-x-2"><dt>{field?.label ?? name}</dt><dd className="break-all text-slate-300">{text}</dd></div>;
            })}
          </dl>
        )}
      </div>
    );
  });
}
