'use client';

import { toast } from '@/lib/toast';

import { useMemo, useState } from 'react';
import { Select, SelectContent, SelectItem, SelectPortal, SelectTrigger } from '@/components/ui/select';
import { accessSelector, accessSelectorKeys, selectorParameters, supportsSelectorDecision, validSelectorParameters, type AccessSelectorKey, type SelectorField } from '@shared/access-selectors';
import type { AccessCondition, AccessPolicyDefinition } from '@shared/types';
import { ArrowRight, CheckCircle2, ListFilter, Lock, Plus, RefreshCw, Trash2, UserCheck } from 'lucide-react';
import PolicyConditionSummary from './PolicyConditionSummary';
import { selectorOptions, usePolicySelectorOptions, type PolicySelectorOptions } from './usePolicySelectorOptions';

type Decision = 'allow' | 'deny' | 'bypass' | 'non_identity';
type RuleSection = 'include' | 'require' | 'exclude';
type RuleValue = string | string[];

interface RuleRow {
  id: string;
  type: AccessSelectorKey | 'provider' | '';
  original?: AccessCondition;
  values: Record<string, RuleValue>;
}

const DECISIONS: Array<{ value: Decision; label: string; desc: string; color: string }> = [
  { value: 'allow', label: 'Allow', desc: 'Grant access when policy rules match.', color: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400' },
  { value: 'deny', label: 'Deny', desc: 'Block access when policy rules match.', color: 'border-red-500/30 bg-red-500/10 text-red-400' },
  { value: 'bypass', label: 'Bypass', desc: 'Skip Access authentication for matching requests.', color: 'border-blue-500/30 bg-blue-500/10 text-blue-400' },
  { value: 'non_identity', label: 'Service Auth', desc: 'Authenticate services without an interactive login.', color: 'border-purple-500/30 bg-purple-500/10 text-purple-400' }
];

const SECTION_META: Record<RuleSection, { title: string; color: string; help: string }> = {
  include: {
    title: 'Include',
    color: 'text-emerald-400 bg-emerald-500/10 border-emerald-500/20',
    help: 'Users or contexts that can enter this policy.'
  },
  require: {
    title: 'Require',
    color: 'text-blue-400 bg-blue-500/10 border-blue-500/20',
    help: 'Additional checks that must also be true.'
  },
  exclude: {
    title: 'Exclude',
    color: 'text-red-400 bg-red-500/10 border-red-500/20',
    help: 'Users or contexts removed from this policy.'
  }
};

const newRule = (): RuleRow => ({
  id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
  type: '',
  values: {},
});

function buildCondition(rule: RuleRow): AccessCondition | null {
  if (rule.original) return rule.original;
  const selector = accessSelector(rule.type);
  if (!selector) return null;
  const values = Object.fromEntries(selector.fields.flatMap(field => {
    const raw = rule.values[field.key];
    let value = typeof raw === 'string' && !field.preserveWhitespace ? raw.trim() : raw;
    if (field.format === 'country' && typeof value === 'string') value = value.toUpperCase();
    return value === undefined || (field.optional && value === '') ? [] : [[field.key, value]];
  }));
  return validSelectorParameters(selector, values) ? { [rule.type]: values } : null;
}

function decodeRules(conditions: AccessCondition[] | undefined, section: RuleSection): RuleRow[] {
  return (conditions ?? []).map((original, index) => {
    const entries = Object.entries(selectorParameters(original) ?? {});
    const [key, parameters] = entries[0] ?? [];
    const id = section + '-' + index;
    const selector = accessSelector(key);
    if (entries.length === 1 && selector && validSelectorParameters(selector, parameters)) {
      return { id, type: key as AccessSelectorKey, values: parameters as RuleRow['values'], original };
    }
    return { id, type: 'provider', values: {}, original };
  });
}

export default function AccessPolicyForm({ initial, onSave, onCancel, submitLabel, submitDisabled, compact }: {
  initial?: AccessPolicyDefinition;
  onSave: (changes: Partial<AccessPolicyDefinition>) => Promise<void>;
  onCancel: () => void;
  submitLabel: string;
  submitDisabled?: boolean;
  compact?: boolean;
}) {
  const [name, setName] = useState(initial?.name ?? '');
  const [decision, setDecision] = useState<Decision>((initial?.decision as Decision | undefined) ?? 'allow');
  const [sessionDuration, setSessionDuration] = useState(initial?.session_duration ?? (initial ? '' : '24h'));
  const [approvalRequired, setApprovalRequired] = useState(!!initial?.approval_required);
  const [approverEmails, setApproverEmails] = useState(initial?.approval_groups?.[0]?.email_addresses?.join(', ') ?? '');
  const [purposeJustificationRequired, setPurposeJustificationRequired] = useState(!!initial?.purpose_justification_required);
  const [isolationRequired, setIsolationRequired] = useState(!!initial?.isolation_required);
  const [approvalDirty, setApprovalDirty] = useState(false);

  const [includeRules, setIncludeRules] = useState<RuleRow[]>(() => initial ? decodeRules(initial.include, 'include') : [newRule()]);
  const [requireRules, setRequireRules] = useState<RuleRow[]>(() => decodeRules(initial?.require, 'require'));
  const [excludeRules, setExcludeRules] = useState<RuleRow[]>(() => decodeRules(initial?.exclude, 'exclude'));

  const options = usePolicySelectorOptions();
  const [submitting, setSubmitting] = useState(false);

  const selectedDecision = useMemo(() => DECISIONS.find(item => item.value === decision) || DECISIONS[0], [decision]);

  const getRules = (section: RuleSection) => {
    if (section === 'include') return includeRules;
    if (section === 'require') return requireRules;
    return excludeRules;
  };

  const setRules = (section: RuleSection, rows: RuleRow[]) => {
    if (section === 'include') setIncludeRules(rows);
    else if (section === 'require') setRequireRules(rows);
    else setExcludeRules(rows);
  };

  const addRule = (section: RuleSection) => {
    setRules(section, [...getRules(section), newRule()]);
  };

  const updateRule = (section: RuleSection, id: string, updates: Partial<RuleRow>) => {
    setRules(section, getRules(section).map(rule => {
      if (rule.id !== id) return rule;
      const next = { ...rule, ...updates, original: undefined };
      if (updates.type !== undefined && updates.type !== rule.type) next.values = {};
      return next;
    }));
  };

  const removeRule = (section: RuleSection, id: string) => {
    setRules(section, getRules(section).filter(rule => rule.id !== id));
  };

  function buildConditions(section: RuleSection) {
    return getRules(section).map((row, index) => {
      const condition = buildCondition(row);
      const selector = accessSelector(row.type);
      if (!condition) throw new Error(`Complete ${SECTION_META[section].title} rule ${index + 1}${selector ? ` (${selector.label})` : ''}.`);
      if (selector && !supportsSelectorDecision(selector, decision) && (!row.original || initial?.decision !== decision)) {
        throw new Error(`${selector.label} is unavailable for the selected Access decision.`);
      }
      return condition;
    });
  }

  const approvalLocked = !!initial?.approval_groups?.length && (initial.approval_groups.length > 1 ||
    initial.approval_groups.some(group => group.email_list_uuid || (group.approvals_needed ?? 1) !== 1 || !group.email_addresses?.length));
  const updatePurposeJustification = (enabled: boolean) => {
    setApprovalDirty(true);
    setPurposeJustificationRequired(enabled);

    if (!enabled) {
      setApprovalRequired(false);
      setApproverEmails('');
    }
  };

  const handleSubmit = async () => {
    if (!name.trim()) {
      toast.error('Policy name is required.');
      return;
    }

    if (includeRules.length === 0) {
      toast.error('Add at least one Include rule.');
      return;
    }

    let conditions;
    try {
      conditions = { include: buildConditions('include'), require: buildConditions('require'), exclude: buildConditions('exclude') };
    } catch (error) {
      toast.failure(error, 'Complete all Access rules before saving.');
      return;
    }

    const approvalEmails = approverEmails
      .split(/[,;\n]+/)
      .map(email => email.trim())
      .filter(Boolean);

    if (!approvalLocked && approvalRequired && approvalEmails.length === 0) {
      toast.error('Enter at least one approver email.');
      return;
    }

    setSubmitting(true);

    const payload: AccessPolicyDefinition = {
      name: name.trim(), decision, ...conditions, isolation_required: isolationRequired,
      ...(!approvalLocked && (!initial || approvalDirty) && {
        purpose_justification_required: purposeJustificationRequired,
        approval_required: approvalRequired,
        approval_groups: approvalRequired ? [{ approvals_needed: 1, email_addresses: approvalEmails }] : [],
      }),
      ...(sessionDuration.trim() && { session_duration: sessionDuration.trim() }),
    };
    const changes: Partial<AccessPolicyDefinition> = initial
      ? Object.fromEntries(Object.entries(payload).filter(([key, value]) => {
        const before = initial[key as keyof AccessPolicyDefinition];
        const fallback = Array.isArray(value) ? [] : typeof value === 'boolean' ? false : undefined;
        return JSON.stringify(value) !== JSON.stringify(before ?? fallback);
      }))
      : payload;

    try {
      await onSave(changes);
    } catch (error) {
      toast.failure(error, 'Could not save the Access policy.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
      <div className={compact ? "grid gap-5" : "grid grid-cols-1 xl:grid-cols-12 gap-8 items-start"}>
        <div className={compact ? "space-y-5" : "xl:col-span-8 space-y-8"}>
          <section className="space-y-4">
            <div className="flex items-center gap-3">
              <UserCheck className="w-5 h-5 text-orange-500" />
              <h2 className="text-xl font-bold text-white">Policy Identity</h2>
            </div>

            <div className="glass-panel p-6 space-y-5">
              <div>
                <label className="block mb-2 text-[10px] font-black text-slate-500 uppercase tracking-widest">Policy Name</label>
                <input
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  className="input-glass w-full h-12"
                  placeholder="Engineering access"
                />
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                <div>
                  <label className="block mb-2 text-[10px] font-black text-slate-500 uppercase tracking-widest">Decision</label>
                  <Select value={decision} onValueChange={(value) => setDecision((value || 'allow') as Decision)}>
                    <SelectTrigger className="w-full h-12">
                      <span className="text-sm text-slate-200">{selectedDecision.label}</span>
                    </SelectTrigger>
                    <SelectPortal>
                      <SelectContent className="z-[70]">
                        {DECISIONS.map(item => (
                          <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>
                        ))}
                      </SelectContent>
                    </SelectPortal>
                  </Select>
                  <p className="text-[11px] text-slate-500 mt-2">{selectedDecision.desc}</p>
                </div>

                <div>
                  <label className="block mb-2 text-[10px] font-black text-slate-500 uppercase tracking-widest">Session Duration</label>
                  <input
                    value={sessionDuration}
                    onChange={(event) => setSessionDuration(event.target.value)}
                    className="input-glass w-full h-12"
                    placeholder="24h"
                  />
                  <p className="text-[11px] text-slate-500 mt-2">Use Cloudflare duration syntax, such as 1h, 24h, or 168h.</p>
                </div>
              </div>
            </div>
          </section>

          <RuleSectionEditor
            section="include"
            rules={includeRules}
            options={options}
            decision={decision}
            onAdd={() => addRule('include')}
            onUpdate={(id, updates) => updateRule('include', id, updates)}
            onRemove={(id) => removeRule('include', id)}
          />

          <RuleSectionEditor
            section="require"
            rules={requireRules}
            options={options}
            decision={decision}
            onAdd={() => addRule('require')}
            onUpdate={(id, updates) => updateRule('require', id, updates)}
            onRemove={(id) => removeRule('require', id)}
          />

          <RuleSectionEditor
            section="exclude"
            rules={excludeRules}
            options={options}
            decision={decision}
            onAdd={() => addRule('exclude')}
            onUpdate={(id, updates) => updateRule('exclude', id, updates)}
            onRemove={(id) => removeRule('exclude', id)}
          />
        </div>

        <aside className={compact ? "space-y-5" : "xl:col-span-4 space-y-8 sticky top-24"}>
          <section>
            <div className="flex items-center gap-3 mb-6 text-emerald-400">
              <div className="w-8 h-8 rounded-lg bg-emerald-500/10 flex items-center justify-center border border-emerald-500/20">
                <ArrowRight className="w-4 h-4" />
              </div>
              <h2 className="text-xl font-bold text-white">Settings</h2>
            </div>

            <div className="glass-panel p-6 space-y-6">
              {approvalLocked ? <p className="text-sm text-slate-400">Approval settings use Cloudflare groups and are retained.</p> : <>
              <ToggleRow
                label="Purpose Justification"
                description="Ask users to provide business context."
                checked={purposeJustificationRequired}
                onChange={updatePurposeJustification}
              />
              {purposeJustificationRequired && (
                <div className="space-y-4 rounded-2xl border border-white/5 bg-white/[0.02] p-4">
                  <ToggleRow
                    label="Approval Required"
                    description="Require explicit approval after users provide justification."
                    checked={approvalRequired}
                    onChange={enabled => { setApprovalDirty(true); setApprovalRequired(enabled); }}
                  />
                  {approvalRequired && (
                    <div>
                      <label className="block mb-2 text-[10px] font-black text-slate-500 uppercase tracking-widest">Approver Emails</label>
                      <textarea
                        value={approverEmails}
                        onChange={event => { setApprovalDirty(true); setApproverEmails(event.target.value); }}
                        className="input-glass w-full min-h-24 resize-y py-3"
                        placeholder="security@example.com, manager@example.com"
                      />
                      <p className="text-[11px] text-slate-500 mt-2">Separate multiple approvers with commas or new lines.</p>
                    </div>
                  )}
                </div>
              )}
              </>}
              <ToggleRow
                label="Browser Isolation"
                description="Require isolation for sessions matching this policy."
                checked={isolationRequired}
                onChange={setIsolationRequired}
              />

              <button type="button"
                disabled={submitting || submitDisabled}
                onClick={handleSubmit}
                className="btn-orange w-full h-14 rounded-2xl font-black uppercase tracking-widest disabled:opacity-50"
              >
                {submitting ? (
                  <span className="flex items-center gap-2">
                    <RefreshCw className="w-4 h-4 animate-spin" />
                    Saving?
                  </span>
                ) : (
                  <span className="flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4" />
                    {submitLabel}
                  </span>
                )}
              </button>

              <button type="button"
                onClick={onCancel}
                className="w-full h-11 text-slate-500 hover:text-white transition-colors text-[10px] font-black uppercase tracking-[0.2em]"
              >
                Cancel
              </button>
            </div>
          </section>
        </aside>
      </div>
  );
}

function RuleSectionEditor({
  section, rules, options, decision, onAdd, onUpdate, onRemove,
}: {
  section: RuleSection;
  rules: RuleRow[];
  options: PolicySelectorOptions;
  decision: Decision;
  onAdd: () => void;
  onUpdate: (id: string, updates: Partial<RuleRow>) => void;
  onRemove: (id: string) => void;
}) {
  const meta = SECTION_META[section];

  return (
    <section className="space-y-4">
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <ListFilter className="w-5 h-5 text-orange-500" />
          <div>
            <h2 className="text-xl font-bold text-white">{meta.title}</h2>
            <p className="text-xs text-slate-500 mt-1">{meta.help}</p>
          </div>
        </div>
        <button type="button" onClick={onAdd} className="btn-ghost flex items-center gap-2 text-xs">
          <Plus className="w-4 h-4" />
          Add Rule
        </button>
      </div>

      <div className="glass-panel p-6 space-y-3">
        {rules.length === 0 ? (
          <button type="button" onClick={onAdd}
            className="w-full p-5 rounded-2xl border border-dashed border-white/10 text-slate-500 hover:text-orange-400 hover:border-orange-500/30 transition-colors"
          >
            Add {meta.title} rule
          </button>
        ) : rules.map((rule, index) => {
          if (rule.type === 'provider' && rule.original) {
            return (
              <div key={rule.id} className="rounded-lg border border-white/10 p-3">
                <PolicyConditionSummary condition={rule.original} options={options} />
                <p className="mt-2 text-xs text-slate-400">Edit this rule in Cloudflare.</p>
              </div>
            );
          }
          const selector = accessSelector(rule.type);
          return (
            <div key={rule.id} className="grid grid-cols-[minmax(0,1fr)_44px] gap-3 items-start md:grid-cols-[180px_minmax(0,1fr)_44px]">
              <div>
                <p className="mb-2 text-[9px] font-black text-slate-500 uppercase tracking-widest">Selector</p>
                <Select value={rule.type} onValueChange={value => {
                  if (value !== null && accessSelector(value)) onUpdate(rule.id, { type: value as AccessSelectorKey });
                }}>
                  <SelectTrigger aria-label={[meta.title, 'rule', index + 1, 'selector'].join(' ')} className="w-full min-h-11">
                    <span className="text-left text-sm text-slate-200">{selector?.label ?? 'Select rule type'}</span>
                  </SelectTrigger>
                  <SelectPortal>
                    <SelectContent className="z-[70]">
                      {accessSelectorKeys.map(key => {
                        const option = accessSelector(key)!;
                        return <SelectItem disabled={!supportsSelectorDecision(option, decision)} key={key} value={key}>{option.label}</SelectItem>;
                      })}
                    </SelectContent>
                  </SelectPortal>
                </Select>
              </div>

              <div className="col-span-2 row-start-2 grid min-w-0 gap-3 md:col-span-1 md:row-start-auto">
                {selector?.fields.map(field => (
                  <RuleValueInput key={field.key} field={field} options={options} value={rule.values[field.key]}
                    manualId={rule.type === 'device_posture' && field.key === 'integration_uid' && !!rule.values.account_id}
                    onChange={value => onUpdate(rule.id, { values: {
                      ...rule.values, [field.key]: value,
                      ...(rule.type === 'device_posture' && field.key === 'account_id' &&
                        rule.values.account_id !== value && { integration_uid: '' }),
                    } })}
                  />
                ))}
                {selector?.hint && <p className="mt-5 rounded-lg border border-white/10 p-3 text-sm text-slate-400">{selector.hint}</p>}
              </div>

              <button type="button" aria-label={['Remove', meta.title, 'rule', index + 1].join(' ')} onClick={() => onRemove(rule.id)}
                className="w-11 h-11 mt-5 rounded-xl bg-white/5 border border-white/5 flex items-center justify-center hover:bg-red-500/10 hover:border-red-500/30 text-slate-500 hover:text-red-500 transition-all"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function RuleValueInput({ field, options, value, manualId, onChange }: {
  field: SelectorField;
  options: PolicySelectorOptions;
  value?: RuleValue;
  manualId?: boolean;
  onChange: (value: RuleValue) => void;
}) {
  const label = <span className="block mb-2 text-[9px] font-black text-slate-500 uppercase tracking-widest">
    {field.label}{field.optional && ' (optional)'}
  </span>;

  if (field.choices) {
    const selected = Array.isArray(value) ? value : [];
    return (
      <fieldset className="min-w-0">
        <legend>{label}</legend>
        <div className="flex flex-wrap gap-x-3 gap-y-2 rounded-lg border border-white/10 p-3">
          {field.choices.map(choice => (
            <label key={choice} className="flex items-center gap-2 text-sm capitalize text-slate-300">
              <input type="checkbox" checked={selected.includes(choice)} onChange={event =>
                onChange(event.target.checked ? [...selected, choice] : selected.filter(item => item !== choice))} />
              {choice}
            </label>
          ))}
        </div>
      </fieldset>
    );
  }

  const text = typeof value === 'string' ? value : '';
  if (field.source && !manualId) {
    const state = options[field.source];
    const items = selectorOptions(field, options);
    const selected = items.find(option => option.id === text);
    const placeholder = !state ? 'Loading options…' : state.status === 'unavailable' ? 'Cloudflare options unavailable' :
      items.length === 0 ? 'No matching options' : 'Select an option';
    return (
      <div className="min-w-0">
        {label}
        <Select value={text} disabled={!items.length} onValueChange={choice => { if (choice) onChange(choice); }}>
          <SelectTrigger aria-label={field.label} className="w-full min-h-11">
            <span className="truncate text-sm text-slate-300">{selected?.name ?? (text || placeholder)}</span>
          </SelectTrigger>
          <SelectPortal>
            <SelectContent className="z-[70]">
              {items.map(option => <SelectItem key={option.id} value={option.id}>{option.name}</SelectItem>)}
            </SelectContent>
          </SelectPortal>
        </Select>
        {text && !selected && state && <p className="mt-1 text-xs text-slate-400">{state.status === 'unavailable' ? placeholder : 'Saved option is unavailable.'}</p>}
      </div>
    );
  }

  return (
    <label className="block min-w-0">
      {label}
      <input value={text} onChange={event => onChange(event.target.value)} className="input-glass w-full h-11"
        placeholder={manualId ? 'Posture integration ID' : field.placeholder} />
    </label>
  );
}


function ToggleRow({
  label,
  description,
  checked,
  onChange
}: {
  label: string;
  description: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div>
        <div className="flex items-center gap-2">
          <Lock className="w-4 h-4 text-slate-500" />
          <span className="text-sm font-bold text-white">{label}</span>
        </div>
        <p className="text-[11px] text-slate-500 mt-1 leading-relaxed">{description}</p>
      </div>
      <button type="button"
        onClick={() => onChange(!checked)}
        className={`w-10 h-5 rounded-full transition-colors relative shrink-0 ${checked ? 'bg-emerald-500' : 'bg-white/10'}`}
      >
        <span className={`absolute top-1 w-3 h-3 rounded-full bg-white transition-all ${checked ? 'left-6' : 'left-1'}`} />
      </button>
    </div>
  );
}
