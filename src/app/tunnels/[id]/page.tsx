'use client';

import { useEffect, useState, use } from 'react';
import { useRouter } from 'next/navigation';
import AppLayout from '@/components/layout/AppLayout';
import { getTunnelDetail, updateTunnel, manageTunnelRoutes } from '@/lib/api';
import {
  Plus, Trash2, RefreshCw, Server, AlertTriangle,
  Shield, Info, Lock, Eye, EyeOff, Copy, ExternalLink,
  ChevronRight, Globe, Settings, Map
} from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { requireActionSuccess, toast } from '@/lib/toast';
import TunnelHostnameModal from '@/components/tunnels/TunnelHostnameModal';
import TunnelHealthBadge from '@/components/tunnels/TunnelHealthBadge';
import ManageInCloudflare, { useCloudflareAccountId } from '@/components/cloudflare/ManageInCloudflare';
import type { TunnelDetail, TunnelHostnameChange } from '@shared/types';

const TABS = [
  { id: 'overview', name: 'Overview', icon: Info },
  { id: 'routes', name: 'CIDR Routes', icon: Map },
  { id: 'apps', name: 'Published Apps', icon: Globe },
];

export default function TunnelDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const accountId = useCloudflareAccountId();
  const router = useRouter();
  const [tunnel, setTunnel] = useState<TunnelDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState('overview');
  const [showToken, setShowToken] = useState(false);
  const [processing, setProcessing] = useState(false);

  // Modals
  const [addRouteModal, setAddRouteModal] = useState(false);
  const [renameModal, setRenameModal] = useState(false);
  const [hostnameModal, setHostnameModal] = useState<Pick<TunnelHostnameChange, 'action' | 'rule'>>();

  // Form States
  const [newCidr, setNewCidr] = useState('');
  const [newName, setNewName] = useState('');

  const fetchDetail = async () => {
    setLoading(true);
    try {
      const res = await getTunnelDetail(id);
      setTunnel(res.data.result || null);
      setNewName(res.data.result?.name || '');
    } catch (error) {
      toast.failure(error, 'Failed to fetch tunnel details');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { fetchDetail(); }, [id]);

  const copyToClipboard = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success('Copied to clipboard.');
    } catch (error) {
      toast.failure(error, 'Could not copy to the clipboard.');
    }
  };

  const handleRename = async () => {
    setProcessing(true);
    try {
      const { data } = await updateTunnel(id, newName);
      requireActionSuccess(data, 'Could not rename the tunnel.');
      toast.success('Tunnel renamed.');
      setRenameModal(false);
      fetchDetail();
    } catch (error) {
      toast.failure(error, 'Failed to rename tunnel');
    } finally {
      setProcessing(false);
    }
  };

  const handleAddRoute = async () => {
    setProcessing(true);
    try {
      const { data } = await manageTunnelRoutes(id, 'ADD', newCidr);
      requireActionSuccess(data, 'Could not add the CIDR route.');
      toast.success('CIDR route added.');
      setAddRouteModal(false);
      setNewCidr('');
      fetchDetail();
    } catch (error) {
      toast.failure(error, 'Failed to add route');
    } finally {
      setProcessing(false);
    }
  };

  const handleDeleteRoute = async (routeId: string) => {
    if (!confirm('Are you sure you want to delete this route?')) return;
    setProcessing(true);
    try {
      const { data } = await manageTunnelRoutes(id, 'DELETE', undefined, routeId);
      requireActionSuccess(data, 'Could not delete the CIDR route.');
      toast.success('CIDR route deleted.');
      fetchDetail();
    } catch (error) {
      toast.failure(error, 'Failed to delete route');
    } finally {
      setProcessing(false);
    }
  };

  if (loading) return (
    <AppLayout>
      <div className="flex items-center justify-center h-64">
        <div className="w-8 h-8 rounded-full border-4 border-[#f38020] border-t-transparent animate-spin" />
      </div>
    </AppLayout>
  );

  if (!tunnel) return (
    <AppLayout>
      <div className="glass-panel p-12 text-center">
        <AlertTriangle className="w-12 h-12 text-red-500 mx-auto mb-4" />
        <h2 className="text-xl font-bold text-white mb-2">Tunnel not found</h2>
        <button onClick={() => window.history.back()} className="text-[#f38020] hover:underline">Go Back</button>
      </div>
    </AppLayout>
  );

  return (
    <AppLayout>
      <div className="mb-8">
        <div className="flex items-center gap-2 text-slate-500 text-sm mb-2">
          <button onClick={() => window.history.back()} className="hover:text-white transition-colors">Tunnels</button>
          <ChevronRight className="w-4 h-4" />
          <span className="text-slate-300">{tunnel.name}</span>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex min-w-0 items-center gap-3 sm:gap-4">
            <div className={`flex size-12 shrink-0 items-center justify-center rounded-2xl border border-white/10 bg-linear-to-br from-white/10 to-transparent ${tunnel.status === 'CONNECTED' ? 'shadow-[0_0_20px_rgba(16,185,129,0.15)]' : ''}`}>
              <Server className={`w-6 h-6 ${tunnel.status === 'CONNECTED' ? 'text-emerald-400' : 'text-slate-400'}`} />
            </div>
            <div className="min-w-0">
              <h1 className="flex items-center gap-2 text-2xl font-bold text-white sm:text-3xl">
                <span className="min-w-0 break-words">{tunnel.name}</span>
                <button onClick={() => setRenameModal(true)} aria-label="Rename tunnel" className="shrink-0 rounded-lg p-2 text-slate-500 transition-colors hover:bg-white/5 hover:text-white">
                  <Settings className="w-4 h-4" />
                </button>
              </h1>
              <p className="font-mono text-sm break-all text-slate-500">{tunnel.cfTunnelId}</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <TunnelHealthBadge health={tunnel.health} />
            <ManageInCloudflare accountId={accountId} target={{ kind: 'tunnel', id: tunnel.cfTunnelId }} />
          </div>
        </div>
      </div>

      {/* Tabs */}
      <div className="mb-6 flex w-fit max-w-full flex-wrap gap-1 rounded-xl border border-white/5 bg-white/5 p-1 sm:mb-8 sm:gap-2">
        {TABS.map(tab => (
          <button
            key={tab.id}
            onClick={() => setActiveTab(tab.id)}
            aria-pressed={activeTab === tab.id}
            className={`flex items-center gap-1.5 rounded-lg px-2.5 py-2 text-sm font-semibold transition-colors sm:gap-2 sm:px-4 ${activeTab === tab.id ? 'bg-[#f38020] text-white' : 'text-slate-400 hover:text-white hover:bg-white/5'}`}
          >
            <tab.icon className="w-4 h-4" />
            {tab.name}
          </button>
        ))}
      </div>

      <div className="space-y-6">
        {activeTab === 'overview' && (
          <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
            <div className="xl:col-span-2 space-y-6">
              <div className="glass-panel p-6">
                <h3 className="text-lg font-bold text-white mb-6 flex items-center gap-2">
                  <Info className="w-5 h-5 text-[#f38020]" />
                  Tunnel Overview
                </h3>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
                  <div>
                    <label className="text-xs font-bold text-slate-500 uppercase tracking-widest block mb-1">Created At</label>
                    <p className="text-white font-medium">{tunnel.createdAt ? new Date(tunnel.createdAt).toLocaleString('en-in',{dateStyle: 'medium', timeStyle: 'short', hour12: false}) : '—'}</p>
                  </div>
                  <div>
                    <label className="text-xs font-bold text-slate-500 uppercase tracking-widest block mb-1">Last seen</label>
                    <p className="text-white font-medium">
                      {tunnel.conns_active_at ? new Date(tunnel.conns_active_at).toLocaleString('en-in',{dateStyle: 'medium', timeStyle: 'short', hour12: false}) : 'N/A'}
                    </p>
                  </div>
                  <div>
                    <label className="text-xs font-bold text-slate-500 uppercase tracking-widest block mb-1">Account ID</label>
                    <p className="font-mono text-sm break-all text-white">{tunnel.cfOverview?.account_id || '—'}</p>
                  </div>
                  <div>
                    <label className="text-xs font-bold text-slate-500 uppercase tracking-widest block mb-1">Architecture</label>
                    <p className="text-white font-medium">cloudflared</p>
                  </div>
                  <div>
                    <label className="text-xs font-bold text-slate-500 uppercase tracking-widest block mb-1">CloudGate apps</label>
                    <p className="text-white font-medium">{tunnel.applicationCount ?? '—'}</p>
                  </div>
                </div>
              </div>

              <div className="glass-panel p-6 border-orange-500/10">
                <h3 className="text-lg font-bold text-white mb-6 flex items-center gap-2">
                  <Shield className="w-5 h-5 text-[#f38020]" />
                  Tunnel Token
                </h3>
                <p className="text-slate-400 text-sm mb-4">Use this token to authenticate your local cloudflared connector.</p>

                <div className="rounded-xl border border-white/10 bg-black/40 p-3 sm:p-4">
                  <div className="flex flex-wrap items-center gap-3">
                    <Lock className="w-4 h-4 text-slate-600 shrink-0" />
                    <div className="min-w-0 flex-1 basis-32 font-mono text-xs break-all text-slate-300">
                      {showToken ? tunnel.token : '•'.repeat(64)}
                    </div>
                    <div className="ml-auto flex shrink-0 items-center gap-2">
                      <button
                        onClick={() => setShowToken(!showToken)}
                        className="p-2 rounded-lg bg-white/5 hover:bg-white/10 text-slate-400 hover:text-white transition-all"
                        title={showToken ? "Hide Token" : "Show Token"}
                      >
                        {showToken ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                      <button
                        onClick={() => tunnel.token && copyToClipboard(tunnel.token)}
                        className="p-2 rounded-lg bg-white/5 hover:bg-white/10 text-slate-400 hover:text-white transition-all"
                        title="Copy Token"
                      >
                        <Copy className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <div className="space-y-6">
              <div className="glass-panel p-6">
                <h3 className="text-lg font-bold text-white mb-4">Summary</h3>
                <div className="space-y-4">
                  <div className="flex justify-between items-center py-2 border-b border-white/5">
                    <span className="text-slate-400 text-sm">Applications</span>
                    <span className="text-white font-bold">{tunnel.config?.ingress?.filter((i) => i.hostname).length || 0}</span>
                  </div>
                  <div className="flex justify-between items-center py-2 border-b border-white/5">
                    <span className="text-slate-400 text-sm">CIDR Routes</span>
                    <span className="text-white font-bold">{tunnel.routes?.length || 0}</span>
                  </div>
                  <div className="flex justify-between items-center py-2 border-b border-white/5">
                    <span className="text-slate-400 text-sm">Active Connections</span>
                    <span className="text-white font-bold">{tunnel.cfOverview?.connections?.length || 0}</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {activeTab === 'routes' && (
          <div className="glass-panel overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/5 bg-white/2 p-4 sm:p-6">
              <div>
                <h3 className="text-lg font-bold text-white">CIDR Routes</h3>
                <p className="text-sm text-slate-500 mt-1">Manage private network routes for this tunnel</p>
              </div>
              <button onClick={() => setAddRouteModal(true)} className="btn-orange text-sm px-4 py-2">
                <Plus className="w-4 h-4" /> Add Route
              </button>
            </div>

            <div role="region" aria-label="CIDR routes table" tabIndex={0} className="overflow-x-auto">
              <table className="w-full text-left">
                <thead>
                  <tr className="text-xs font-bold text-slate-500 uppercase tracking-widest border-b border-white/5">
                    <th className="px-6 py-4">Network Route</th>
                    <th className="px-6 py-4">Tunnel</th>
                    <th className="px-6 py-4">Created At</th>
                    <th className="px-6 py-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5">
                  {tunnel.routes?.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="px-6 py-12 text-center text-slate-500 italic">No network routes configured</td>
                    </tr>
                  ) : tunnel.routes.map((r) => (
                    <tr key={r.id} className="hover:bg-white/1 transition-colors group/row">
                      <td className="px-6 py-4">
                        <code className="text-emerald-400 font-bold bg-emerald-500/5 px-2 py-1 rounded-lg border border-emerald-500/10">{r.network}</code>
                      </td>
                      <td className="px-6 py-4 text-slate-400 text-sm">{tunnel.name}</td>
                      <td className="px-6 py-4 text-slate-500 text-sm">{new Date(r.created_at).toLocaleDateString()}</td>
                      <td className="px-6 py-4 text-right">
                        <button
                          onClick={() => handleDeleteRoute(r.id)}
                          aria-label={`Delete route ${r.network}`}
                          className="rounded-lg p-2 text-slate-500 transition-colors hover:bg-red-500/10 hover:text-red-500"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {activeTab === 'apps' && (
          <div className="glass-panel overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/5 bg-white/2 p-4 sm:p-6">
              <div>
                <h3 className="text-lg font-bold text-white">Published Applications</h3>
                <p className="text-sm text-slate-500 mt-1">Ingress rules from Cloudflare Tunnel configuration</p>
              </div>
              <button
                onClick={() => router.push(`/applications?add=true&tunnelId=${id}`)}
                className="btn-orange text-sm px-4 py-2"
              >
                <Plus className="w-4 h-4" /> Add Application
              </button>
            </div>

            <div className="divide-y divide-white/5">
              {!tunnel.config?.ingress?.length ? (
                <div className="p-12 text-center text-slate-500 italic">No published applications found</div>
              ) : tunnel?.config?.ingress?.map((rule, idx) => (
                <div key={idx} className={`flex flex-wrap items-center justify-between gap-3 p-4 transition-colors hover:bg-white/1 sm:p-6 ${!rule.hostname ? 'bg-black/20 opacity-50' : ''}`}>
                  <div className="flex min-w-0 flex-[1_1_15rem] items-center gap-3 sm:gap-4">
                    <div className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-white/5">
                      {rule.hostname ? <Globe className="w-5 h-5 text-blue-400" /> : <AlertTriangle className="w-5 h-5 text-slate-600" />}
                    </div>
                    <div className="min-w-0 break-all">
                      <h4 className="font-bold text-white">{rule.hostname || 'Default (Fallback)'}{rule.path && <span className="text-slate-400"> {rule.path}</span>}</h4>
                      <p className="text-xs text-slate-500 font-mono mt-1">{rule.service}</p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    {rule.hostname && (
                      <>
                        <a href={`https://${rule.hostname}`} target="_blank" rel="noopener noreferrer" className="p-2 rounded-lg hover:bg-white/5 text-slate-500 hover:text-white transition-all">
                          <ExternalLink className="w-4 h-4" />
                        </a>
                        {!rule.hostname.includes('*') && tunnel.cfOverview?.config_src !== 'local' && <>
                          <button type="button" aria-label={`Edit ${rule.hostname}${rule.path ? ' ' + rule.path : ''}`}
                            onClick={() => setHostnameModal({ action: 'edit', rule: { hostname: rule.hostname!, service: rule.service, path: rule.path } })}
                            className="p-2 rounded-lg text-slate-400 hover:bg-white/5 hover:text-[#f38020]">
                            <Settings className="w-4 h-4" />
                          </button>
                          <button type="button" aria-label={`Delete ${rule.hostname}${rule.path ? ' ' + rule.path : ''}`}
                            onClick={() => setHostnameModal({ action: 'delete', rule: { hostname: rule.hostname!, service: rule.service, path: rule.path } })}
                            className="p-2 rounded-lg text-slate-400 hover:bg-red-500/10 hover:text-red-400">
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </>}
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {hostnameModal && <TunnelHostnameModal tunnelId={id} {...hostnameModal} onClose={() => setHostnameModal(undefined)}
        onSaved={() => { setHostnameModal(undefined); void fetchDetail(); }} />}

      {/* Modals */}
      <Modal isOpen={renameModal} onClose={() => setRenameModal(false)} title="Rename Tunnel" maxWidth="sm">
        <div className="space-y-4 py-4">
          <div className="space-y-1">
            <label className="text-xs font-bold text-slate-400 uppercase">Tunnel Name</label>
            <input
              type="text"
              value={newName}
              onChange={e => setNewName(e.target.value)}
              className="input-glass"
              placeholder="Primary Tunnel"
            />
          </div>
          <button onClick={handleRename} disabled={processing} className="btn-orange w-full py-3">
            {processing ? <span className="animate-spin" /> : 'Update Tunnel'}
          </button>
        </div>
      </Modal>

      <Modal isOpen={addRouteModal} onClose={() => setAddRouteModal(false)} title="Add CIDR Route" maxWidth="sm">
        <div className="space-y-4 py-4">
          <div className="space-y-1">
            <label className="text-xs font-bold text-slate-400 uppercase">IP Range (CIDR)</label>
            <input
              type="text"
              value={newCidr}
              onChange={e => setNewCidr(e.target.value)}
              className="input-glass"
              placeholder="192.168.1.0/24"
            />
            <p className="text-[10px] text-slate-500">The IP destination range for this route.</p>
          </div>
          <button onClick={handleAddRoute} disabled={processing} className="btn-orange w-full py-3">
            {processing ? <RefreshCw className="w-4 h-4 animate-spin mx-auto" /> : 'Create Route'}
          </button>
        </div>
      </Modal>
    </AppLayout>
  );
}
