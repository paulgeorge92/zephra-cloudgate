'use client';

import { useEffect, useState, use, useMemo } from 'react';
import type { ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import AppLayout from '@/components/layout/AppLayout';
import { getFirewallPolicy, getFirewallCategories, getGatewayLists, getFirewallAppTypes, getFirewallVirtualNetworks } from '@/lib/api';
import { FirewallPolicy, FirewallContentCategory, ReusableList, FirewallAppType } from '@shared/types';
import { FIELD_LABELS, getActionConfig, OPERATORS } from '@/lib/wirefilter.util';
import { parseWirefilter, type ParsedCondition, type WirefilterExpression } from '@/lib/wirefilter-syntax';
import { ChevronLeft, Shield, Activity, Globe, Clock, Info, Code, CheckCircle2, XCircle, AlertTriangle, Settings2, ListFilter, Users, ExternalLink, MessageSquare, Lock, ArrowRight } from 'lucide-react';
import Link from 'next/link';
import { GatewayRuleActions } from '@/components/firewall/GatewayRuleActions';
import ManageInCloudflare, { useCloudflareAccountId } from '@/components/cloudflare/ManageInCloudflare';

const TYPE_COLORS: Record<string, string> = {
  NETWORK: 'text-orange-400 bg-orange-500/10 border-orange-500/30',
  DNS: 'text-blue-400 bg-blue-500/10 border-blue-500/30',
  HTTP: 'text-purple-400 bg-purple-500/10 border-purple-500/30',
};

function RawWirefilter({ label, expression }: { label: string; expression: string }) {
  return <pre aria-label={label} className="whitespace-pre-wrap break-all rounded-xl border border-white/5 bg-black/30 p-4 text-xs leading-relaxed text-slate-300">{expression}</pre>;
}

function fieldLabel(field: string) {
  const base = field.replace(/\[\*?\]/g, '');
  if (Object.hasOwn(FIELD_LABELS, field)) return FIELD_LABELS[field];
  return Object.hasOwn(FIELD_LABELS, base) ? FIELD_LABELS[base] : field;
}

function isVirtualNetworkCondition({ field, operator, isList }: ParsedCondition) {
  return !isList && (field === 'net.vnet_id' || field === 'http.conn.vnet_id') &&
    ['==', '!=', 'in', 'not in'].includes(operator);
}

function usesVirtualNetworks(expression: WirefilterExpression | null): boolean {
  switch (expression?.kind) {
    case 'condition': return isVirtualNetworkCondition(expression);
    case 'group': return expression.clauses.some(usesVirtualNetworks);
    case 'modifier': return usesVirtualNetworks(expression.clause);
    default: return false;
  }
}

function ConditionTree({ expression, renderValue }: { expression: WirefilterExpression; renderValue: (condition: ParsedCondition) => ReactNode }) {
  if (expression.kind === 'raw') return <RawWirefilter label="Wirefilter clause" expression={expression.text} />;
  if (expression.kind === 'group') {
    const operator = expression.operator.toUpperCase();
    return (
      <div role="group" aria-label={operator + ' group'} className="space-y-3 rounded-xl border border-white/10 p-3 sm:p-4">
        {expression.clauses.map((clause, index) => (
          <div key={index} className="space-y-3">
            {index > 0 && <p className="w-fit rounded-md bg-blue-500/15 px-2 py-1 text-xs font-semibold text-blue-300">{operator}</p>}
            <ConditionTree expression={clause} renderValue={renderValue} />
          </div>
        ))}
      </div>
    );
  }
  if (expression.kind === 'modifier') {
    const label = { not: 'NOT', any: 'ANY element matches', all: 'ALL elements match' }[expression.operator];
    return (
      <div role="group" aria-label={label} className="space-y-2 rounded-xl border border-blue-500/20 p-3">
        <p className="text-xs font-semibold text-blue-300">{label}</p>
        <ConditionTree expression={expression.clause} renderValue={renderValue} />
      </div>
    );
  }
  const operator = OPERATORS.find(option => option.id === expression.operator)?.label ?? expression.operator;
  const hasValue = expression.operator !== 'is present' && expression.operator !== 'is not present';
  return (
    <div className="grid min-w-0 gap-2 rounded-xl border border-white/5 bg-black/30 p-3 text-sm md:grid-cols-[minmax(0,1fr)_minmax(0,0.65fr)_minmax(0,1.2fr)]">
      <span className="break-all font-semibold text-slate-200" title={expression.field}>{fieldLabel(expression.field)}</span>
      <span className="break-words font-medium text-emerald-400">{operator}</span>
      {hasValue && <div className="min-w-0 break-words">{renderValue(expression)}</div>}
    </div>
  );
}

export default function FirewallDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const accountId = useCloudflareAccountId();
  const router = useRouter();
  const [record, setRecord] = useState<{ id: string; policy?: FirewallPolicy; error?: string }>();
  const current = record?.id === id ? record : undefined;
  const policy = current?.policy;
  const error = current?.error;
  const [categories, setCategories] = useState<FirewallContentCategory[]>([]);
  const [appTypes, setAppTypes] = useState<FirewallAppType[]>([]);
  const [lists, setLists] = useState<ReusableList[]>([]);
  const [virtualNetworks, setVirtualNetworks] = useState<{ policyId: string; names: Map<string, string> }>();
  useEffect(() => {
    let active = true;
    getFirewallPolicy(id).then(({ data }) => {
      if (!data.success || data.result?.id !== id) throw new Error(data.message || 'Could not load the Gateway rule.');
      if (active) setRecord({ id, policy: data.result });
    }).catch(error => {
      if (active) setRecord({ id, error: error instanceof Error ? error.message : 'Could not load the Gateway rule.' });
    });
    Promise.allSettled([getFirewallCategories(), getGatewayLists(), getFirewallAppTypes()]).then(([categories, lists, types]) => {
      if (!active) return;
      setCategories(categories.status === 'fulfilled' && categories.value.data.success ? categories.value.data.result ?? [] : []);
      setLists(lists.status === 'fulfilled' && lists.value.data.success ? lists.value.data.result ?? [] : []);
      setAppTypes(types.status === 'fulfilled' && types.value.data.success ? types.value.data.result ?? [] : []);
    });
    return () => { active = false; };
  }, [id]);

  const parsedTraffic = useMemo(() => parseWirefilter(policy?.traffic || ''), [policy?.traffic]);
  const parsedIdentity = useMemo(() => parseWirefilter(policy?.identity || ''), [policy?.identity]);
  const parsedPosture = useMemo(() => parseWirefilter(policy?.device_posture || ''), [policy?.device_posture]);
  const needsVirtualNetworks = usesVirtualNetworks(parsedTraffic) || usesVirtualNetworks(parsedIdentity);
  useEffect(() => {
    if (!needsVirtualNetworks) return;
    const abort = new AbortController();
    getFirewallVirtualNetworks(abort.signal).then(({ data }) => {
      if (!abort.signal.aborted && data.success && Array.isArray(data.result)) {
        const names = new Map(data.result.map(({ id, name }) => [id.toLowerCase(), name]));
        setVirtualNetworks({ policyId: id, names });
      }
    }).catch(() => {
      // Keep the saved IDs visible when the optional lookup fails.
    });
    return () => abort.abort();
  }, [id, needsVirtualNetworks]);

  const virtualNetworkNames = virtualNetworks?.policyId === id ? virtualNetworks.names : undefined;
  const showRawTraffic = !!parsedTraffic && parsedTraffic.kind !== 'raw';
  const showRawIdentity = !!parsedIdentity && parsedIdentity.kind !== 'raw';
  const policyAction = policy ? getActionConfig(policy.action) : undefined;

  const findCategoryById = (id: string, cats: FirewallContentCategory[]): FirewallContentCategory | undefined => {
    for (const cat of cats) {
      if (cat.id.toString() === id) return cat;
      if (cat.subcategories) {
        const found = findCategoryById(id, cat.subcategories);
        if (found) return found;
      }
    }
    return undefined;
  };

  const resolveValue = (condition: ParsedCondition) => {
    const { field, value, values = [value], isList } = condition;
    if (isList) {
      const list = lists.find(l => l.id === value);
      return list ? (
        <Link href={`/lists/${list.id}`} title={list.description || undefined}>
          <span className="flex items-center gap-1.5 text-blue-400 font-semibold underline underline-offset-4 decoration-blue-500/30">
            {list.name}
            <ExternalLink className="w-3 h-3" />
          </span>
        </Link>
      ) : `$${value}`;
    }

    const networkNames = isVirtualNetworkCondition(condition) ? virtualNetworkNames : undefined;
    switch (fieldLabel(field)) {
      case 'Content Categories':
      case 'Security Categories':
        return (
          <div className="flex flex-wrap gap-2">
            {values.map((idStr, index) => {
              const cat = findCategoryById(idStr, categories);
              return (
                <span
                  key={index}
                  title={cat?.description || undefined}
                  className="px-2 py-0.5 rounded bg-slate-800 border border-slate-700 text-[13px] text-slate-300 flex items-center gap-1"
                >
                  {cat ? cat.name : `ID: ${idStr}`}
                  <Info className="w-2.5 h-2.5 opacity-40" />
                </span>
              );
            })}
          </div>
        );
      case 'Application':
        return (
          <div className="flex flex-wrap gap-2">
            {values.map((idStr, index) => {
              const appType = appTypes.find(a => a.id.toString() === idStr);
              return (
                <span
                  key={index}
                  title={appType?.description || undefined}
                  className="px-2 py-0.5 rounded bg-slate-800 border border-slate-700 text-[13px] text-slate-300 flex items-center gap-1"
                >
                  {appType ? appType.name : `App ID: ${idStr}`}
                  <Info className="w-2.5 h-2.5 opacity-40" />
                </span>
              );
            })}
          </div>
        );

      default: {
        if (values.length > 1) {
          return (
            <div className="flex flex-wrap gap-2">
              {values.map((val, idx) => {
                const name = networkNames?.get(val.toLowerCase());
                return (
                  <span key={idx} title={name ? val : undefined} className="px-2 py-0.5 rounded bg-slate-800 border border-slate-700 text-[13px] text-slate-300">
                    {name ?? val}
                  </span>
                );
              })}
            </div>
          );
        }
        const name = networkNames?.get(value.toLowerCase());
        return <span title={name ? value : undefined} className="text-slate-200">{name ?? value}</span>;
      }
    }
  };

  if (!current) return (
    <AppLayout>
      <div className="flex flex-col items-center justify-center h-[70vh] space-y-4">
        <div className="w-12 h-12 rounded-full border-4 border-[#f38020] border-t-transparent animate-spin" />
        <p className="text-slate-500 text-sm animate-pulse tracking-widest uppercase font-bold">Policy Analysis in Progress</p>
      </div>
    </AppLayout>
  );

  if (error || !policy) return (
    <AppLayout>
      <div className="glass-panel p-12 text-center max-w-2xl mx-auto mt-20">
        <div className="w-20 h-20 bg-red-500/5 rounded-full flex items-center justify-center mx-auto mb-6 border border-red-500/10">
          <AlertTriangle className="w-10 h-10 text-red-500" />
        </div>
        <h2 className="text-2xl font-bold text-white mb-2">Sync Error</h2>
        <p className="text-slate-500 mb-8 leading-relaxed">{error || 'The requested Gateway policy could not be found or has been removed from Cloudflare.'}</p>
        <button onClick={() => router.push('/firewall')} className="btn-orange px-10 py-3 rounded-xl font-bold">Return to Dashboard</button>
      </div>
    </AppLayout>
  );

  return (
    <AppLayout>
      <div className="mb-8 animate-in fade-in duration-700">
        <button
          onClick={() => router.push('/firewall')}
          className="flex items-center gap-2 text-slate-500 hover:text-white transition-all text-xs font-bold uppercase tracking-widest mb-6 group"
        >
          <ChevronLeft className="w-4 h-4 group-hover:-translate-x-1 transition-transform" />
          Back to Policies
        </button>

        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-white/5 pb-8">
          <div className="flex items-center gap-6">
            <div className="w-16 h-16 rounded-[2rem] flex items-center justify-center bg-gradient-to-br from-white/10 to-transparent border border-white/10 shadow-xl relative group overflow-hidden">
              <div className="absolute inset-0 bg-gradient-to-tr from-[#f38020]/20 to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-500" />
              {policy.type === 'DNS' && <Globe className="w-8 h-8 text-blue-400 relative z-10" />}
              {policy.type === 'NETWORK' && <Activity className="w-8 h-8 text-orange-400 relative z-10" />}
              {policy.type === 'HTTP' && <Shield className="w-8 h-8 text-purple-400 relative z-10" />}
            </div>
            <div className="space-y-2">
              <div className="flex items-center gap-3">
                <h1 className="text-4xl font-extrabold text-white tracking-tight">{policy.name}</h1>
                <div className="flex items-center gap-2">
                  {policy.enabled ? (
                    <span className="flex items-center gap-1.5 text-[10px] bg-emerald-500/10 text-emerald-400 px-3 py-1 rounded-full border border-emerald-500/20 font-bold uppercase tracking-widest">
                      <CheckCircle2 className="w-3 h-3" />
                      Active
                    </span>
                  ) : (
                    <span className="flex items-center gap-1.5 text-[10px] bg-slate-800 text-slate-400 px-3 py-1 rounded-full border border-slate-700 font-bold uppercase tracking-widest">
                      <XCircle className="w-3 h-3" />
                      Disabled
                    </span>
                  )}
                  <span className={`px-3 py-1 rounded-full border text-[10px] font-bold tracking-widest uppercase ${TYPE_COLORS[policy.type]}`}>
                    {policy.type} Layer
                  </span>
                </div>
              </div>
              <p className="text-slate-400 text-lg font-medium">{policy.description || 'Secure Gateway Policy configuration for your organization.'}</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <GatewayRuleActions rule={policy} onUpdated={updated => setRecord({ id, policy: updated })} />
            <ManageInCloudflare accountId={accountId} target={{ kind: 'firewall', id: policy.id }} />
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* Left Column: Scope (Conditions) */}
        <div className="lg:col-span-8 space-y-8 animate-in slide-in-from-left-4 duration-700">
          <section>
            <div className="flex items-center gap-3 mb-6">
              <div className="w-8 h-8 rounded-lg bg-[#f38020]/10 flex items-center justify-center border border-[#f38020]/20">
                <span className="text-xs font-black text-[#f38020]">IF</span>
              </div>
              <h3 className="text-xl font-bold text-white tracking-tight">Scope & Conditions</h3>
              <div className="h-px flex-1 bg-gradient-to-r from-white/10 to-transparent ml-4" />
            </div>

            <div className="space-y-6">
              {/* Traffic Condition Block */}
              <div className="glass-panel p-6 border-white/10 relative overflow-hidden group">
                <div className="absolute top-0 right-0 p-3 opacity-10 group-hover:opacity-20 transition-opacity">
                  <Activity className="w-12 h-12" />
                </div>

                <div className="flex items-center gap-2 text-[10px] font-black text-slate-500 uppercase tracking-[0.2em] mb-6">
                  <ListFilter className="w-3.5 h-3.5 text-[#f38020]" />
                  Traffic Matches
                </div>

                <div className="space-y-4">
                  {parsedTraffic?.kind === 'raw' ? <RawWirefilter label="Saved traffic Wirefilter expression" expression={policy.traffic} /> :
                    parsedTraffic ? <ConditionTree expression={parsedTraffic} renderValue={resolveValue} /> :
                      <p className="py-5 text-sm text-slate-400">No traffic conditions defined.</p>}
                </div>
              </div>

              {parsedIdentity && (
                <div className="glass-panel p-6 border-blue-500/10">
                  <h4 className="mb-4 flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
                    <Users className="size-4 text-blue-400" /> Identity Matches
                  </h4>
                  {parsedIdentity.kind === 'raw' ? <RawWirefilter label="Saved identity Wirefilter expression" expression={policy.identity ?? ''} />
                    : <ConditionTree expression={parsedIdentity} renderValue={resolveValue} />}
                </div>
              )}
              {parsedPosture && (
                <div className="glass-panel p-6 border-blue-500/10">
                  <h4 className="mb-4 flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
                    <Shield className="size-4 text-blue-400" /> Device posture
                  </h4>
                  {parsedPosture.kind === 'raw' ? <RawWirefilter label="Saved device posture Wirefilter expression" expression={policy.device_posture ?? ''} />
                    : <ConditionTree expression={parsedPosture} renderValue={resolveValue} />}
                </div>
              )}
            </div>
          </section>

          {/* Raw Code Block */}
          {(showRawTraffic || showRawIdentity || (parsedPosture && parsedPosture.kind !== 'raw')) && <section className="animate-in fade-in duration-1000 delay-300">
            <div className="flex items-center gap-3 mb-6">
              <div className="w-8 h-8 rounded-lg bg-white/5 flex items-center justify-center border border-white/10">
                <Code className="w-4 h-4 text-slate-400" />
              </div>
              <h3 className="text-lg font-bold text-white tracking-tight">Wirefilter (Raw Expression)</h3>
            </div>
            <div className="space-y-3">
              {showRawTraffic && <RawWirefilter label="Saved traffic Wirefilter expression" expression={policy.traffic} />}
              {showRawIdentity && <RawWirefilter label="Saved identity Wirefilter expression" expression={policy.identity!} />}
              {parsedPosture && parsedPosture.kind !== 'raw' && <RawWirefilter label="Saved device posture Wirefilter expression" expression={policy.device_posture ?? ''} />}
            </div>
          </section>}
        </div>

        {/* Right Column: Actions & Settings */}
        <div className="lg:col-span-4 space-y-8 animate-in slide-in-from-right-4 duration-700">
          <section>
            <div className="flex items-center gap-3 mb-6 text-emerald-400">
              <div className="w-8 h-8 rounded-lg bg-emerald-500/10 flex items-center justify-center border border-emerald-500/20">
                <ArrowRight className="w-4 h-4" />
              </div>
              <h3 className="text-xl font-bold text-white tracking-tight">Action & Settings</h3>
            </div>

            <div className="glass-panel p-8 border-emerald-500/10 space-y-8">
              <div className="space-y-2 text-sm text-slate-300">
                <p><strong className="text-white">Precedence</strong> {policy.precedence}</p>
                {policy.expiration?.expires_at && <p><strong className="text-white">Expires</strong> {new Date(policy.expiration.expires_at).toLocaleString()}</p>}
                {policy.schedule && <details><summary className="cursor-pointer font-semibold text-white">DNS schedule</summary>
                  <dl className="mt-2 space-y-1">{Object.entries(policy.schedule).map(([day, hours]) => <div className="flex gap-2" key={day}>
                    <dt className="capitalize text-slate-400">{day.replaceAll('_', ' ')}</dt><dd>{hours}</dd>
                  </div>)}</dl>
                </details>}
              </div>
              {/* Action Selection Mock */}
              <div className="space-y-4">
                <label className="text-[10px] font-black text-slate-500 uppercase tracking-[0.2em]">Enforced Logic</label>
                <div className={`p-4 rounded-2xl border-2 flex items-center justify-between shadow-2xl ${policyAction?.color || 'text-slate-300 bg-slate-500/10 border-slate-500/30'}`}>
                  <div className="flex items-center gap-3">
                    <Lock className="w-5 h-5" />
                    <span className="font-black text-lg uppercase tracking-wider">{policyAction?.ui_string || policy.action}</span>
                  </div>
                  <CheckCircle2 className="w-6 h-6 opacity-30" />
                </div>
                <p className="text-[10px] text-slate-500 leading-relaxed italic">
                  Gateway will immediately execute this action when all conditions in the scope are met.
                </p>
              </div>

              {/* Rule Settings Breakdown */}
              <div className="space-y-6 pt-6 border-t border-white/5">
                <h4 className="text-xs font-black text-slate-400 uppercase tracking-widest">Enhanced settings</h4>

                <div className="space-y-5">
                  {/* Block Page Toggle Mapping */}
                  <div className="flex items-start gap-4">
                    <div className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 border transition-colors ${policy.rule_settings?.block_page_enabled ? 'bg-emerald-500/10 border-emerald-500/30' : 'bg-white/5 border-white/10'}`}>
                      <MessageSquare className={`w-5 h-5 ${policy.rule_settings?.block_page_enabled ? 'text-emerald-400' : 'text-slate-500'}`} />
                    </div>
                    <div className="flex-1">
                      <div className="flex justify-between items-center mb-1">
                        <span className="text-sm font-bold text-white">Custom Block Page</span>
                        <span className={`text-[9px] font-black px-1.5 py-0.5 rounded ${policy.rule_settings?.block_page_enabled ? 'bg-emerald-500 text-white' : 'bg-slate-700 text-slate-400'}`}>
                          {policy.rule_settings?.block_page_enabled ? 'ON' : 'OFF'}
                        </span>
                      </div>
                      <p className="text-[10px] text-slate-500 leading-relaxed mb-3">Redirect users to a tailored security restricted page.</p>
                      {policy.rule_settings?.block_page?.target_uri && (
                        <div className="bg-black/40 p-3 rounded-xl border border-white/5 group">
                          <span className="text-[9px] font-bold text-slate-500 uppercase block mb-1">Target URI</span>
                          <a
                            href={policy.rule_settings.block_page.target_uri}
                            target="_blank"
                            className="text-[10px] text-blue-400 underline decoration-blue-500/20 truncate block"
                          >
                            {policy.rule_settings.block_page.target_uri}
                          </a>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Notification Toggle Mapping */}
                  <div className="flex items-start gap-4">
                    <div className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 border transition-colors ${policy.rule_settings?.notification_settings?.enabled ? 'bg-emerald-500/10 border-emerald-500/30' : 'bg-white/5 border-white/10'}`}>
                      <Settings2 className={`w-5 h-5 ${policy.rule_settings?.notification_settings?.enabled ? 'text-emerald-400' : 'text-slate-500'}`} />
                    </div>
                    <div className="flex-1">
                      <div className="flex justify-between items-center mb-1">
                        <span className="text-sm font-bold text-white">Rule Notifications</span>
                        <span className={`text-[9px] font-black px-1.5 py-0.5 rounded ${policy.rule_settings?.notification_settings?.enabled ? 'bg-emerald-500 text-white' : 'bg-slate-700 text-slate-400'}`}>
                          {policy.rule_settings?.notification_settings?.enabled ? 'ON' : 'OFF'}
                        </span>
                      </div>
                      <p className="text-[10px] text-slate-500 leading-relaxed">Alert the Cloudflare One Client when this policy is triggered.</p>
                    </div>
                  </div>
                </div>
              </div>

              {/* Timestamp Metadata */}
              <div className="pt-8 border-t border-white/5 space-y-4">
                <div className="flex items-center gap-3">
                  <div className="w-8 h-8 rounded-lg bg-white/5 flex items-center justify-center shrink-0">
                    <Clock className="w-4 h-4 text-slate-400" />
                  </div>
                  <div>
                    <span className="text-[9px] font-bold text-slate-500 uppercase block">Last Synchronized</span>
                    <span className="text-sm text-white font-medium">{policy.updated_at ? new Date(policy.updated_at).toLocaleString() : 'Never'}</span>
                  </div>
                </div>
              </div>
            </div>
          </section>
        </div>
      </div>
    </AppLayout>
  );
}
