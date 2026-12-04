'use client';

import { requireActionSuccess, toast } from '@/lib/toast';

import { useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import AppLayout from '@/components/layout/AppLayout';
import { getAccessPolicy, getAppsUsingPolicy, deleteAccessPolicy } from '@/lib/api';
import { Shield, ChevronLeft, ExternalLink, Clock, AppWindow, UserCheck, Globe, RefreshCw, CheckCircle2, XCircle, Info, Layers, Activity, Trash2, AlertTriangle, type LucideIcon } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import type { AccessApp, AccessCondition, AccessPolicy } from '@shared/types';
import PolicyConditionSummary from '@/components/policies/PolicyConditionSummary';
import { usePolicySelectorOptions, type PolicySelectorOptions } from '@/components/policies/usePolicySelectorOptions';

export default function PolicyDetailPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const [details, setDetails] = useState<{ id: string; policy?: AccessPolicy; apps?: AccessApp[]; error?: string }>();
  const current = details?.id === id ? details : undefined;
  const { policy, apps: allApps = [], error } = current ?? {};
  const options = usePolicySelectorOptions();

  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);

  useEffect(() => {
    let active = true;
    Promise.all([getAccessPolicy(id), getAppsUsingPolicy(id)]).then(([policyResult, appsResult]) => {
      if (!policyResult.data.success || !policyResult.data.result) throw new Error(policyResult.data.message || 'Could not load policy details.');
      if (active) setDetails({ id, policy: policyResult.data.result, apps: appsResult.data.result ?? [] });
    }).catch(error => {
      if (active) setDetails({ id, error: error instanceof Error ? error.message : 'Could not load policy details.' });
    });
    return () => { active = false; };
  }, [id]);


  const handleDelete = async () => {
    setIsDeleting(true);
    try {
      const { data } = await deleteAccessPolicy(id);
      requireActionSuccess(data, 'Could not delete the Access policy.');
      toast.success('Access policy deleted.');
      router.push('/policies');
    } catch (error) {
      toast.failure(error, 'Could not delete the Access policy.');
      setIsDeleting(false);
      setShowDeleteModal(false);
    }
  };

  if (!current) {
    return (
      <AppLayout>
        <div className="flex flex-col items-center justify-center py-40">
          <RefreshCw className="w-12 h-12 text-orange-500 animate-spin mb-4" />
          <p className="text-slate-500 animate-pulse">Loading policy configuration...</p>
        </div>
      </AppLayout>
    );
  }

  if (error || !policy) {
    return (
      <AppLayout>
        <div className="glass-panel p-12 text-center">
          <Shield className="w-16 h-16 text-red-500 mx-auto mb-6 opacity-20" />
          <h2 className="text-2xl font-bold text-white mb-4">Error Loading Policy</h2>
          <p className="text-slate-400 mb-8 max-w-md mx-auto">{error || 'The requested policy could not be found.'}</p>
          <button onClick={() => router.push('/policies')} className="btn-orange flex items-center gap-2 mx-auto">
            <ChevronLeft className="w-4 h-4" /> Back to List
          </button>
        </div>
      </AppLayout>
    );
  }

  const getDecisionBadge = (decision: string) => {
    const configs: Record<string, { bg: string, text: string, icon: LucideIcon }> = {
      allow: { bg: 'bg-emerald-500/10 border-emerald-500/20', text: 'text-emerald-400', icon: CheckCircle2 },
      deny: { bg: 'bg-red-500/10 border-red-500/20', text: 'text-red-400', icon: XCircle },
      bypass: { bg: 'bg-blue-500/10 border-blue-500/20', text: 'text-blue-400', icon: RefreshCw },
      non_identity: { bg: 'bg-purple-500/10 border-purple-500/20', text: 'text-purple-400', icon: Shield },
    };

    const cfg = configs[decision?.toLowerCase()] || { bg: 'bg-slate-500/10 border-slate-500/20', text: 'text-slate-400', icon: Info };
    const Icon = cfg.icon;

    return (
      <span className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full border text-xs font-semibold ${cfg.bg} ${cfg.text}`}>
        <Icon className="w-3.5 h-3.5" />
        {(decision || 'unknown').toUpperCase()}
      </span>
    );
  };

  const formatDate = (dateStr: string) => {
    if (!dateStr) return 'N/A';
    return new Date(dateStr).toLocaleString(undefined, {
      dateStyle: 'medium',
      timeStyle: 'short'
    });
  };

  const getUniqueTypeCount = (rules: AccessCondition[]) => {
    if (!rules || !Array.isArray(rules)) return 0;
    const types = new Set<string>();
    rules.forEach(rule => {
      const keys = Object.keys(rule);
      if (keys.length > 0) types.add(keys[0]);
    });
    return types.size;
  };

  const inclCount = getUniqueTypeCount(policy.include || []);
  const reqCount = getUniqueTypeCount(policy.require || []);
  const exclCount = getUniqueTypeCount(policy.exclude || []);


  return (
    <AppLayout>
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-4">
        <div className="flex items-center gap-4">
          <button onClick={() => router.push('/policies')} className="p-2 rounded-lg bg-white/5 hover:bg-white/10 text-slate-400 transition-colors">
            <ChevronLeft className="w-5 h-5" />
          </button>
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-orange-500/10 border border-orange-500/20 flex items-center justify-center">
              <Shield className="w-6 h-6 text-orange-500" />
            </div>
            <div>
              <h1 className="text-2xl font-bold text-white">{policy.name}</h1>
              <div className="flex items-center gap-2 text-sm text-slate-500">
                <span>Access Policy</span>
                <span>•</span>
                <span className="font-mono">{policy.id}</span>
              </div>
            </div>
          </div>
        </div>
        <div className="flex gap-3">
          <Link href={`/policies/${id}/edit`} className="btn-orange">Edit Policy</Link>
          <button
            onClick={() => setShowDeleteModal(true)}
            className="px-4 py-2 rounded-xl border border-red-500/20 bg-red-500/5 text-red-500 font-bold hover:bg-red-500/10 transition-all flex items-center gap-2 shadow-lg shadow-red-500/5 cursor-pointer"
          >
            <Trash2 className="w-4 h-4" />
            Delete Policy
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-8">
        {/* Left Column: Rules & Details */}
        <div className="xl:col-span-2 space-y-8">

          {/* Section 1: Overview */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-6">
            <OverviewCard label="Action" value={getDecisionBadge(policy.decision)} icon={Activity} />
            {/* <OverviewCard label="Apps Assigned" value={policy.app_count || 0} icon={AppWindow} /> */}
            <OverviewCard label="Total Rules" value={inclCount + reqCount + exclCount} icon={Layers} />
            <OverviewCard label="Session duration" value={policy.session_duration || 'Default'} icon={Clock} />
            <OverviewCard label="Last Updated" value={formatDate(policy.updated_at)} icon={RefreshCw} />
            {/* <OverviewCard label="Created" value={formatDate(policy.createdAt || policy.created_at)} icon={Calendar} />
            <OverviewCard label="Precedence" value={policy.precedence || '0'} icon={Hash} />
            <OverviewCard label="Status" value={policy.enabled !== false ? 'Active' : 'Disabled'} icon={Settings} statusColor={policy.enabled !== false ? 'text-emerald-400' : 'text-slate-500'} /> */}
          </div>

          {/* Section 3: Policy Details (Rules) */}
          <div className="glass-panel p-6">
            <div className="flex items-center gap-2 mb-6">
              <Shield className="w-5 h-5 text-orange-500" />
              <h2 className="text-lg font-bold text-white">Policy Details</h2>
            </div>

            <div className="space-y-6">
              {policy.include && policy.include.length > 0 && (
                <RuleSegment title="Include" items={policy.include} options={options} />
              )}
              {policy.require && policy.require.length > 0 && (
                <RuleSegment title="Require" items={policy.require} options={options} />
              )}
              {policy.exclude && policy.exclude.length > 0 && (
                <RuleSegment title="Exclude" items={policy.exclude} options={options} />
              )}
            </div>
          </div>

          {/* Section 4: Context Details */}
          <div className="glass-panel p-6">
            <div className="flex items-center gap-2 mb-6">
              <Globe className="w-5 h-5 text-blue-500" />
              <h2 className="text-lg font-bold text-white">Context Details</h2>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div className="p-4 rounded-xl border border-white/5 bg-white/[0.01]">
                <div className="text-xs font-bold text-slate-500 uppercase mb-3">Connection Rules</div>
                {policy.connection_rules ? (
                  <pre className="text-xs text-slate-400 overflow-auto max-h-40">{JSON.stringify(policy.connection_rules, null, 2)}</pre>
                ) : (
                  <p className="text-sm text-slate-600 italic">No specific connection rules configured.</p>
                )}
              </div>
              <div className="p-4 rounded-xl border border-white/5 bg-white/[0.01]">
                <div className="text-xs font-bold text-slate-500 uppercase mb-3">Service Token Settings</div>
                <p className="text-sm text-slate-300">
                  {policy.include?.some(rule => rule.service_token || rule.service_token_tag || rule.any_valid_service_token) ? "Service Token Authentication is enabled for this policy." : "No service tokens assigned to this policy."}
                </p>
              </div>
            </div>
          </div>
        </div>

        {/* Right Column: Applications & Additional */}
        <div className="space-y-8">
          {/* Section 2: Applications */}
          <div className="glass-panel p-6 h-fit">
            <div className="flex items-center justify-between mb-6">
              <div className="flex items-center gap-2">
                <AppWindow className="w-5 h-5 text-purple-500" />
                <h2 className="text-lg font-bold text-white">Applications</h2>
              </div>
              <span className="text-xs font-mono text-slate-500 bg-white/5 px-2 py-0.5 rounded-full">{policy.app_count || 0} Total</span>
            </div>

            <div className="space-y-3">
              {allApps && allApps.length > 0 ? (
                <div className="grid grid-cols-1 gap-3">
                  {allApps.map(app => (
                    <a
                      key={app.id}
                      href={app.type === 'self_hosted' ? `https://${app.domain}` : undefined}
                      target="_blank"
                      rel="noreferrer"
                      className={`group flex items-center justify-between p-3.5 rounded-2xl border border-white/5 bg-white/[0.02] hover:bg-white/[0.05] hover:border-white/10 transition-all duration-300 ${app.type === 'self_hosted' ? 'cursor-pointer' : 'cursor-default'}`}
                    >
                      <div className="flex items-center gap-4">
                        <div className="relative">
                          {app.logo_url ? (
                            <img src={app.logo_url} alt="" className="w-10 h-10 rounded-xl object-cover bg-white/5 border border-white/10" />
                          ) : (
                            <div className="w-10 h-10 rounded-xl bg-purple-500/10 border border-purple-500/20 flex items-center justify-center">
                              <AppWindow className="w-5 h-5 text-purple-500" />
                            </div>
                          )}
                          <div className="absolute -bottom-1 -right-1 w-4 h-4 rounded-md bg-emerald-500 border-2 border-[#0f172a] shadow-lg" />
                        </div>
                        <div className="flex flex-col">
                          <span className="text-sm font-bold text-white group-hover:text-purple-400 transition-colors uppercase tracking-tight">{app.name}</span>
                          <span className="text-[11px] font-mono text-slate-500 group-hover:text-slate-400 transition-colors leading-tight">{app.domain}</span>
                        </div>
                      </div>

                      <div className="flex items-center gap-3">
                        <span className={`px-2 py-0.5 rounded-md text-[9px] font-bold uppercase tracking-wider border ${app.type === 'self_hosted'
                          ? 'bg-orange-500/10 border-orange-500/20 text-orange-400'
                          : 'bg-blue-500/10 border-blue-500/20 text-blue-400'
                          }`}>
                          {app.type?.replace('_', ' ')}
                        </span>
                        {app.type === 'self_hosted' && (
                          <ExternalLink className="w-3.5 h-3.5 text-slate-600 group-hover:text-white transition-all transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
                        )}
                      </div>
                    </a>
                  ))}
                </div>
              ) : (
                <div className="text-center py-8">
                  <p className="text-slate-600 text-sm">No applications assigned to this global policy.</p>
                </div>
              )}
            </div>
          </div>

          {/* Section 5: Additional Details */}
          <div className="glass-panel p-6 h-fit shadow-[0_8px_32px_rgba(0,0,0,0.5)]">
            <div className="flex items-center gap-2 mb-6">
              <UserCheck className="w-5 h-5 text-orange-500" />
              <h2 className="text-lg font-bold text-white">Additional Details</h2>
            </div>

            <div className="space-y-4">
              <DetailRow label="Approval Required" value={policy.approval_required ? "Yes" : "No"} highlight={policy.approval_required} />
              <DetailRow label="Approval Groups" value={policy.approval_groups?.length || 0} />
              <DetailRow label="Isolation Required" value={policy.isolation_required ? "Yes" : "No"} />
              <DetailRow label="Purpose Justification" value={policy.purpose_justification_required ? "Optional" : "Disabled"} />

              <div className="pt-4 border-t border-white/5">
                <a
                  href={`https://dash.cloudflare.com/${policy.account_id || '0'}/one/access-controls/policies/${policy.id}/edit`}
                  target="_blank"
                  rel="noreferrer"
                  className="flex items-center justify-center gap-2 p-3 w-full rounded-xl bg-orange-500 text-white font-bold hover:bg-orange-600 transition-colors shadow-lg shadow-orange-500/20"
                >
                  Manage in Cloudflare
                  <ExternalLink className="w-4 h-4" />
                </a>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Delete Confirmation Modal */}
      <Modal
        isOpen={showDeleteModal}
        onClose={() => setShowDeleteModal(false)}
        title="Delete Policy"
        maxWidth="sm"
        footer={
          <div className="flex justify-end gap-3 w-full">
            <button onClick={() => setShowDeleteModal(false)} className="btn-ghost">Cancel</button>
            <button
              onClick={handleDelete}
              disabled={isDeleting}
              className="px-4 py-2 rounded-xl bg-red-500 text-white font-bold hover:bg-red-600 transition-colors flex items-center gap-2 shadow-lg shadow-red-500/20 cursor-pointer"
            >
              {isDeleting ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
              Delete Policy
            </button>
          </div>
        }
      >
        <div className="text-center">
          <div className="w-16 h-16 rounded-full bg-red-500/10 border border-red-500/20 flex items-center justify-center mx-auto mb-4">
            <AlertTriangle className="w-8 h-8 text-red-500" />
          </div>
          <p className="text-slate-300 mb-2 font-medium">Are you sure you want to delete this policy?</p>
          <p className="text-sm text-slate-500">This action is permanent and will remove the policy from Cloudflare. Applications relying on this policy may lose protection.</p>
        </div>
      </Modal>
    </AppLayout>
  );
}

function OverviewCard({ label, value, icon: Icon, statusColor }: any) {
  return (
    <div className="glass-panel p-4 flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <Icon className="w-4 h-4 text-slate-500" />
        <span className="text-xs text-slate-500 font-bold uppercase tracking-wider">{label}</span>
      </div>
      <div className={`text-lg font-bold ${statusColor || 'text-white'}`}>{value}</div>
    </div>
  );
}

function DetailRow({ label, value, highlight }: any) {
  return (
    <div className="flex justify-between items-center py-1">
      <span className="text-sm text-slate-500">{label}</span>
      <span className={`text-sm font-semibold ${highlight ? 'text-orange-400' : 'text-slate-300'}`}>{value}</span>
    </div>
  );
}

function RuleSegment({ title, items, options }: { title: string; items: AccessCondition[]; options: PolicySelectorOptions }) {
  return (
    <div className="space-y-3 rounded-2xl border border-white/5 bg-white/[0.01] p-5">
      <h3 className="text-sm font-bold uppercase tracking-widest text-white">{title}</h3>
      <ul className="space-y-2">
        {items.map((condition, index) => (
          <li key={index} className="rounded-xl border border-white/5 bg-white/[0.03] p-3">
            <PolicyConditionSummary condition={condition} options={options} />
          </li>
        ))}
      </ul>
    </div>
  );
}
