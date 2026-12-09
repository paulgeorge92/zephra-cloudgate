'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import AppLayout from '@/components/layout/AppLayout';
import { getFirewallPolicies, deleteFirewallPolicy } from '@/lib/api';
import { Plus, Trash2, Activity, Globe, Shield, RefreshCw, Clock, CheckCircle2, XCircle, ShieldOff } from 'lucide-react';
import { requireActionSuccess, toast } from '@/lib/toast';
import { FirewallPolicy } from '@shared/types';
import { canManageGatewayPolicy, GatewayRuleActions } from '@/components/firewall/GatewayRuleActions';
import { GatewayOrderDialog } from '@/components/firewall/GatewayOrderDialog';

const TYPE_COLORS: Record<string, string> = {
  NETWORK: 'text-orange-400 bg-orange-500/10 border-orange-500/30',
  DNS: 'text-blue-400 bg-blue-500/10 border-blue-500/30',
  HTTP: 'text-purple-400 bg-purple-500/10 border-purple-500/30',
};

const ACTION_COLORS: Record<string, string> = {
  BLOCK: 'text-red-400 bg-red-500/10 border-red-500/30',
  ALLOW: 'text-green-400 bg-green-500/10 border-green-500/30',
  AUDIT: 'text-yellow-400 bg-yellow-500/10 border-yellow-500/30',
  ISOLATE: 'text-pink-400 bg-pink-500/10 border-pink-500/30',
};

const FIREWALL_TABS = [
  { id: 'NETWORK', name: 'Network', icon: Activity },
  { id: 'DNS', name: 'DNS', icon: Globe },
  { id: 'HTTP', name: 'HTTP', icon: Shield },
] as const;

export default function FirewallPage() {
  const router = useRouter();
  const [rules, setRules] = useState<FirewallPolicy[]>([]);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<'NETWORK' | 'DNS' | 'HTTP'>('NETWORK');
  const [moveRule, setMoveRule] = useState<FirewallPolicy>();
  const [loadError, setLoadError] = useState('');

  const fetchPolicies = async () => {
    setLoading(true);
    try {
      const policiesRes = await getFirewallPolicies();
      if (!policiesRes.data.success || !Array.isArray(policiesRes.data.result)) throw new Error('Could not load the Gateway rules.');
      setRules(policiesRes.data.result);
      setLoadError('');
    } catch {
      setLoadError('CloudGate could not refresh the Gateway rules. Refresh again before changing the order.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { fetchPolicies(); }, []);

  async function handleDelete(e: React.MouseEvent, id: string) {
    e.stopPropagation();
    if (!confirm('Are you sure you want to delete this policy?')) return;
    try {
      const { data } = await deleteFirewallPolicy(id);
      requireActionSuccess(data, 'Could not delete the Gateway rule.');
      toast.success('Gateway rule deleted.');
      fetchPolicies();
    } catch (error) {
      toast.failure(error, 'Could not delete the Gateway rule.');
    }
  }

  const filteredRules = rules.filter(r => r.type === activeTab).sort((a, b) => a.precedence - b.precedence);
  const managedRules = filteredRules.filter(canManageGatewayPolicy);

  return (
    <AppLayout>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4 sm:mb-8">
        <div>
          <h1 className="text-2xl font-bold text-white tracking-tight">Firewall</h1>
          <p className="text-slate-400 text-sm mt-1">Configure advanced Network, DNS, and HTTP Gateway policies</p>
        </div>
        <div className="flex gap-3">
          <button onClick={fetchPolicies} disabled={loading || !!moveRule} aria-label="Refresh Gateway rules" className="p-2 rounded-lg bg-white/5 border border-white/10 hover:bg-white/10 transition-colors">
            <RefreshCw className={`w-4 h-4 text-slate-400 ${loading ? 'animate-spin' : ''}`} />
          </button>
          <button onClick={() => router.push('/firewall/create')} className="btn-orange">
            <Plus className="w-4 h-4" /> Add Policy
          </button>
        </div>
      </div>

      {/* Tabs */}
      <div className="mb-6 flex flex-wrap border-b border-white/5 sm:mb-8">
        {FIREWALL_TABS.map((tab) => (
          <button
            key={tab.id}
            onClick={() => setActiveTab(tab.id)}
            aria-pressed={activeTab === tab.id}
            className={`flex items-center gap-1.5 border-b-2 px-2.5 py-3 text-sm font-semibold transition-colors sm:gap-2 sm:px-6 sm:py-4 ${
              activeTab === tab.id
                ? 'border-[#f38020] text-white bg-white/5 shadow-[inset_0_-10px_10px_-10px_rgba(243,128,32,0.1)]'
                : 'border-transparent text-slate-500 hover:text-slate-300 hover:bg-white/[0.02]'
            }`}
          >
            <tab.icon className={`w-4 h-4 ${activeTab === tab.id ? 'text-[#f38020]' : 'text-slate-500'}`} />
            {tab.name}
            {rules.filter(r => r.type === tab.id).length > 0 && (
              <span className={`ml-1 px-1.5 py-0.5 rounded-md text-[10px] ${
                activeTab === tab.id ? 'bg-[#f38020] text-white' : 'bg-white/10 text-slate-400'
              }`}>
                {rules.filter(r => r.type === tab.id).length}
              </span>
            )}
          </button>
        ))}
      </div>

      {loadError && <p role="alert" className="mb-4 rounded-xl border border-amber-500/30 p-4 text-sm text-amber-300">{loadError}</p>}
      {loading && rules.length === 0 ? (
        <div className="flex flex-col items-center justify-center h-64 space-y-4">
          <div className="w-12 h-12 rounded-full border-4 border-[#f38020] border-t-transparent animate-spin" />
          <p className="text-slate-500 text-sm animate-pulse">Syncing with Cloudflare...</p>
        </div>
      ) : filteredRules.length === 0 && !loadError ? (
        <div className="glass-panel p-20 text-center border-dashed border-white/5">
          <div className="w-20 h-20 bg-orange-500/5 border border-orange-500/10 rounded-full flex items-center justify-center mx-auto mb-6">
            <ShieldOff className="w-10 h-10 text-slate-600" />
          </div>
          <h3 className="text-xl font-bold text-white mb-2">No {activeTab} Policies</h3>
          <p className="text-slate-500 text-sm max-w-md mx-auto mb-8">Start securing your {activeTab.toLowerCase()} team traffic by adding your first rule.</p>
          <button onClick={() => router.push('/firewall/create')} className="btn-orange px-8">
            <Plus className="w-4 h-4" /> Add Policy
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {filteredRules.map((rule) => (
            <article
              key={rule.id}
              aria-label={rule.name}
              className="glass-panel group relative min-w-0 border-white/5 p-4 transition-all hover:border-[#f38020]/20 sm:p-6"
            >
              <div className="flex justify-between items-start mb-4">
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="min-w-0 max-w-full text-lg font-bold break-words text-white transition-colors group-hover:text-[#f38020]">
                      <Link href={'/firewall/' + encodeURIComponent(rule.id)} className="hover:underline">{rule.name}</Link>
                    </h3>
                    {rule.enabled ? (
                      <span className="flex items-center gap-1 text-[10px] bg-emerald-500/10 text-emerald-400 px-2 py-0.5 rounded-full border border-emerald-500/20 font-bold uppercase tracking-wider">
                        <CheckCircle2 className="w-2.5 h-2.5" />
                        Enabled
                      </span>
                    ) : (
                      <span className="flex items-center gap-1 text-[10px] bg-slate-800 text-slate-400 px-2 py-0.5 rounded-full border border-slate-700 font-bold uppercase tracking-wider">
                        <XCircle className="w-2.5 h-2.5" />
                        Disabled
                      </span>
                    )}
                  </div>
                  <p className="text-slate-400 text-sm line-clamp-2 leading-relaxed min-h-[40px]">
                    {rule.description || "No description provided."}
                  </p>
                </div>
                <div className="flex gap-2 ml-4">
                  <button
                    onClick={(e) => handleDelete(e, rule.id)}
                    className="rounded-xl bg-red-500/5 p-2.5 text-slate-500 transition-colors hover:bg-red-500/10 hover:text-red-500"
                    title="Delete Policy"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <div className="mb-4">
                <GatewayRuleActions rule={rule} disabled={loading || !!moveRule} onUpdated={updated => setRules(current => current.map(item => item.id === updated.id ? updated : item))}
                  onMove={!loadError && managedRules.length > 1 ? () => setMoveRule(rule) : undefined} />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/5 pt-4">
                <div className="flex flex-wrap items-center gap-2">
                  <span className={`text-[10px] font-bold px-2.5 py-1 rounded-lg border tracking-wide uppercase ${TYPE_COLORS[rule.type] || 'text-slate-400 bg-white/5 border-white/10'}`}>
                    {rule.type}
                  </span>
                  <span className={`text-[10px] font-bold px-2.5 py-1 rounded-lg border tracking-wide uppercase ${ACTION_COLORS[rule.action] || 'text-slate-400 bg-white/5 border-white/10'}`}>
                    {rule.action}
                  </span>
                </div>
                
                <div className="flex flex-wrap items-center gap-3 text-[10px] font-medium text-slate-500">
                  <span>Precedence {rule.precedence}</span>
                  <span className="flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5" />
                    Edited {rule.updated_at ? new Date(rule.updated_at).toLocaleDateString() : "Unknown"}
                  </span>
                </div>
              </div>
            </article>
          ))}
        </div>
      )}
      {moveRule && <GatewayOrderDialog rule={moveRule} anchors={managedRules.filter(rule => rule.id !== moveRule.id)}
        onClose={() => setMoveRule(undefined)} onMoved={setRules} onRefresh={fetchPolicies} />}
    </AppLayout>
  );
}
