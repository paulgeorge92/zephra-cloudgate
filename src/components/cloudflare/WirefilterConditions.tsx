import type { ReactNode } from 'react';
import { FIELD_LABELS, OPERATORS } from '@/lib/wirefilter.util';
import type { ParsedCondition, WirefilterExpression } from '@/lib/wirefilter-syntax';

export function RawWirefilter({ label, expression }: { label: string; expression: string }) {
  return <pre aria-label={label} className="whitespace-pre-wrap break-all rounded-xl border border-white/5 bg-black/30 p-4 text-xs leading-relaxed text-slate-300">{expression}</pre>;
}

export function wirefilterFieldLabel(field: string, labels: Record<string, string> = FIELD_LABELS) {
  const base = field.replace(/\[\*?\]/g, '');
  if (Object.hasOwn(labels, field)) return labels[field];
  return Object.hasOwn(labels, base) ? labels[base] : field;
}

export function WirefilterValues({ condition, getValueLabel }: { condition: ParsedCondition; getValueLabel?: (value: string) => string | undefined }) {
  const { value, values = [value], isList } = condition;
  if (isList) return <span>${value}</span>;
  if (values.length > 1) {
    return <div className="flex flex-wrap gap-2">
      {values.map((item, index) => {
        const label = getValueLabel?.(item);
        return <span key={index} title={label ? item : undefined} className="min-w-0 wrap-anywhere rounded border border-slate-700 bg-slate-800 px-2 py-0.5 text-[13px] text-slate-300">{label ?? item}</span>;
      })}
    </div>;
  }
  const label = getValueLabel?.(value);
  return <span title={label ? value : undefined} className="text-slate-200">{label ?? value}</span>;
}

export function WirefilterConditionTree({ expression, renderValue, fieldLabels }: {
  expression: WirefilterExpression; renderValue?: (condition: ParsedCondition) => ReactNode; fieldLabels?: Record<string, string>;
}) {
  if (expression.kind === 'raw') return <RawWirefilter label="Wirefilter clause" expression={expression.text} />;
  if (expression.kind === 'group') {
    const operator = expression.operator.toUpperCase();
    return <div role="group" aria-label={operator + ' group'} className="space-y-3 rounded-xl border border-white/10 p-3 sm:p-4">
      {expression.clauses.map((clause, index) => <div key={index} className="space-y-3">
        {index > 0 && <p className="w-fit rounded-md bg-blue-500/15 px-2 py-1 text-xs font-semibold text-blue-300">{operator}</p>}
        <WirefilterConditionTree expression={clause} renderValue={renderValue} fieldLabels={fieldLabels} />
      </div>)}
    </div>;
  }
  if (expression.kind === 'modifier') {
    const label = { not: 'NOT', any: 'ANY element matches', all: 'ALL elements match' }[expression.operator];
    return <div role="group" aria-label={label} className="space-y-2 rounded-xl border border-blue-500/20 p-3">
      <p className="text-xs font-semibold text-blue-300">{label}</p>
      <WirefilterConditionTree expression={expression.clause} renderValue={renderValue} fieldLabels={fieldLabels} />
    </div>;
  }
  const operator = OPERATORS.find(option => option.id === expression.operator)?.label ?? expression.operator;
  const hasValue = expression.operator !== 'is present' && expression.operator !== 'is not present';
  return <div className="grid min-w-0 gap-2 rounded-xl border border-white/5 bg-black/30 p-3 text-sm md:grid-cols-[minmax(0,1fr)_minmax(0,0.65fr)_minmax(0,1.2fr)]">
    <span className="break-all font-semibold text-slate-200" title={expression.field}>{wirefilterFieldLabel(expression.field, fieldLabels)}</span>
    <span className="wrap-break-word font-medium text-emerald-400">{operator}</span>
    {hasValue && <div className="min-w-0 wrap-anywhere">{renderValue ? renderValue(expression) : <WirefilterValues condition={expression} />}</div>}
  </div>;
}
