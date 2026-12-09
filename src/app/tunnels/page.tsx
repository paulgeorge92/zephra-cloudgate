'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { requireActionSuccess, toast } from '@/lib/toast';
import AppLayout from '@/components/layout/AppLayout';
import { getTunnels, createTunnel, deleteTunnel, getCloudflareConfig } from '@/lib/api';
import { Plus, Network, Trash2, RefreshCw, ExternalLink, Clock, Server, AlertTriangle, Layers } from 'lucide-react';
import { Pagination } from '@/components/ui/Pagination';
import { Modal } from '@/components/ui/Modal';
import TunnelHealthBadge from '@/components/tunnels/TunnelHealthBadge';
import { Tunnel } from '@shared/types';

export default function TunnelsPage() {
  const [tunnels, setTunnels] = useState<Tunnel[]>([]);
  const [pagination, setPagination] = useState<{ total: number; pages: number } | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [accountId, setAccountId] = useState('');
  
  // Modal state
  const [deleteModalOpen, setDeleteModalOpen] = useState(false);
  const [tunnelToDelete, setTunnelToDelete] = useState<{ id: string; name: string } | null>(null);
  const [deleting, setDeleting] = useState(false);

  const fetchTunnels = (page = 1) => {
    setLoading(true);
    setLoadError(false);
    Promise.all([
      getTunnels(page, 10),
      getCloudflareConfig().catch(() => undefined)
    ])
      .then(([tunnelsRes, cfRes]) => {
        requireActionSuccess(tunnelsRes.data, 'Could not load tunnels from Cloudflare.');
        setTunnels(tunnelsRes.data.result || []);
        if (tunnelsRes.data.result_info) {
          setPagination({
            total: tunnelsRes.data.result_info.total_count,
            pages: tunnelsRes.data.result_info.total_pages
          });
        }
        if (cfRes?.data?.result?.accountId) {
          setAccountId(cfRes.data.result.accountId);
        }
        setCurrentPage(page);
      })
      .catch(() => setLoadError(true))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    fetchTunnels(1);
  }, []);

  const handlePageChange = (page: number) => {
    fetchTunnels(page);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  async function handleCreate() {
    if (!newName) return;
    setCreating(true);
    try {
      const { data } = await createTunnel(newName);
      requireActionSuccess(data, 'Could not create the tunnel.');
      toast.success('Tunnel created.');
      setNewName('');
      setShowCreate(false);
      fetchTunnels(1);
    } catch (error) {
      toast.failure(error, 'Could not create the tunnel.');
    } finally {
      setCreating(false);
    }
  }

  function handleDeleteClick(id: string, name: string) {
    setTunnelToDelete({ id, name });
    setDeleteModalOpen(true);
  }

  async function confirmDelete() {
    if (!tunnelToDelete) return;
    setDeleting(true);
    try {
      const { data } = await deleteTunnel(tunnelToDelete.id);
      requireActionSuccess(data, 'Could not delete the tunnel.');
      toast.success('Tunnel deleted.');
      setDeleteModalOpen(false);
      setTunnelToDelete(null);
      fetchTunnels(1);
    } catch (error) {
      toast.failure(error, 'Could not delete the tunnel.');
    } finally {
      setDeleting(false);
    }
  }

  function formatUptime(activeAt: string | null) {
    if (!activeAt) return 'N/A';
    const start = new Date(activeAt).getTime();
    const now = new Date().getTime();
    const diff = Math.max(0, now - start);

    const minutes = Math.floor(diff / 60000);
    const hours = Math.floor(minutes / 60);
    const days = Math.floor(hours / 24);

    if (days > 0) return `${days}d ${hours % 24}h`;
    if (hours > 0) return `${hours}h ${minutes % 60}m`;
    return `${minutes}m`;
  }

  return (
    <AppLayout>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4 sm:mb-8">
        <div>
          <h1 className="text-2xl font-bold text-white">Cloudflare Tunnels</h1>
          <p className="text-slate-400 text-sm mt-1">Manage secure connections between your server and Cloudflare network</p>
        </div>
        <button onClick={() => setShowCreate(true)} className="btn-orange">
          <Plus className="w-4 h-4" /> Create Tunnel
        </button>
      </div>

      {showCreate && (
        <div className="glass-panel p-6 mb-6">
          <h3 className="font-semibold text-white mb-4">Create New Tunnel</h3>
          <div className="grid max-w-md grid-cols-[auto_1fr] gap-3 sm:flex">
            <input type="text" placeholder="tunnel-name" value={newName} onChange={e => setNewName(e.target.value)}
              className="input-glass col-span-2 min-w-0 flex-1" onKeyDown={e => e.key === 'Enter' && handleCreate()} />
            <button onClick={handleCreate} disabled={creating} className="btn-orange">
              {creating ? <span className="w-4 h-4 rounded-full border-2 border-white/50 border-t-white animate-spin" /> : 'Create'}
            </button>
            <button onClick={() => setShowCreate(false)} className="btn-ghost justify-self-start">Cancel</button>
          </div>
        </div>
      )}

      {loading ? (
        <div className="flex items-center justify-center h-64">
          <RefreshCw className="w-8 h-8 text-[#f38020] animate-spin" />
        </div>
      ) : loadError ? (
        <div className="glass-panel space-y-3 p-10 text-center">
          <p className="text-sm text-slate-300">CloudGate could not load tunnels from Cloudflare.</p>
          <button type="button" className="btn-ghost" onClick={() => fetchTunnels(currentPage)}>Try again</button>
        </div>
      ) : tunnels.length === 0 ? (
        <div className="glass-panel p-16 text-center">
          <Network className="w-16 h-16 text-slate-600 mx-auto mb-4" />
          <h3 className="text-lg font-semibold text-white mb-2">No tunnels found</h3>
          <p className="text-slate-500 text-sm mb-6">Create a tunnel to securely connect your applications.</p>
          <button onClick={() => setShowCreate(true)} className="btn-orange"><Plus className="w-4 h-4" /> Create Tunnel</button>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 mb-8">
            {tunnels.map((t) => (
              <div key={t.id} className="glass-panel flex min-w-0 flex-col justify-between p-4 sm:p-6">
                <div>
                  <div className="mb-6 flex flex-wrap items-start justify-between gap-3">
                    <Link href={`/tunnels/${t.id}`} className="group/identity flex min-w-0 items-center gap-3">
                      <div className={`shrink-0 rounded-2xl p-3 transition-all group-hover/identity:scale-105 ${t.health === 'HEALTHY' ? 'bg-emerald-500/10 border border-emerald-500/20' : 'bg-yellow-500/10 border border-yellow-500/20'}`}>
                        <Server className={`w-6 h-6 ${t.health === 'HEALTHY' ? 'text-emerald-400' : 'text-yellow-400'}`} />
                      </div>
                      <div className="min-w-0 break-words">
                        <h3 className="font-bold text-white text-lg group-hover/identity:text-[#f38020] transition-colors">{t.name}</h3>
                        <p className="mt-0.5 font-mono text-xs break-all text-slate-500">
                          ID: {t.cfTunnelId}
                        </p>
                      </div>
                    </Link>
                    <div className="flex items-center gap-2">
                      <TunnelHealthBadge health={t.health} />
                      <button onClick={() => handleDeleteClick(t.id, t.name)} className="text-slate-500 hover:text-red-400 p-2 rounded-lg hover:bg-red-500/10 transition-all">
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-y-4 gap-x-6 mb-6 py-4 border-y border-white/5">
                    <div className="flex flex-col gap-1 min-w-[80px]">
                      <div className="flex items-center gap-1.5 text-slate-500">
                        <Clock className="w-3 h-3 text-[#f38020]" />
                        <span className="text-[10px] font-bold uppercase tracking-wider">Uptime</span>
                      </div>
                      <p className="text-xs font-bold text-white">
                        {t.status === 'CONNECTED' ? formatUptime(t.conns_active_at || null) : '—'}
                      </p>
                    </div>

                    <div className="flex flex-col gap-1 min-w-[80px]">
                      <div className="flex items-center gap-1.5 text-slate-500">
                        <Layers className="w-3 h-3 text-blue-400" />
                        <span className="text-[10px] font-bold uppercase tracking-wider">CloudGate apps</span>
                      </div>
                      <p className="text-xs font-bold text-white">
                        {t.applicationCount ?? 'Unavailable'}
                      </p>
                    </div>

                    <div className="flex flex-col gap-1 min-w-[80px] relative group/routes">
                      <div className="flex items-center gap-1.5 text-slate-500">
                        <Network className="w-3 h-3 text-purple-400" />
                        <span className="text-[10px] font-bold uppercase tracking-wider">Routes</span>
                      </div>
                      <p className="text-xs font-bold text-white">
                        {t.routes?.length ?? '—'}
                      </p>
                      {t.routes && t.routes.length > 0 && (
                        <div className="absolute bottom-full left-0 mb-2 invisible group-hover/routes:visible bg-black/95 border border-white/10 rounded-lg p-3 z-20 w-max max-w-[200px] shadow-2xl backdrop-blur-xl">
                          <p className="text-[10px] font-bold text-slate-500 uppercase mb-2">Network Routes</p>
                          <ul className="space-y-1">
                            {t.routes.map((r: string) => (
                              <li key={r} className="text-xs font-mono text-emerald-400">{r}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex justify-between items-center px-1">
                  <a
                    href={`https://dash.cloudflare.com/${accountId || '0'}/one/networks/connectors/cloudflare-tunnels/cfd_tunnel/${t.cfTunnelId}/edit?tab=overview`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-[11px] font-semibold text-slate-400 hover:text-[#f38020] transition-all flex items-center gap-1.5 group/guide"
                  >
                    <Server className="w-3.5 h-3.5 transition-transform group-hover/guide:scale-110" />
                    Connector Installation Guide
                    <ExternalLink className="w-3 h-3 opacity-0 group-hover/guide:opacity-100 transition-all" />
                  </a>
                </div>
              </div>
            ))}
          </div>

          {pagination && pagination.pages > 1 && (
            <div className="mb-8">
              <Pagination
                currentPage={currentPage}
                totalPages={pagination.pages}
                totalItems={pagination.total}
                onPageChange={handlePageChange}
              />
            </div>
          )}
        </>
      )}

      {/* Delete Confirmation Modal */}
      <Modal
        isOpen={deleteModalOpen}
        onClose={() => !deleting && setDeleteModalOpen(false)}
        title="Delete Tunnel"
        maxWidth="sm"
        footer={(
          <div className="flex gap-3 justify-end">
            <button 
              onClick={() => setDeleteModalOpen(false)} 
              disabled={deleting}
              className="btn-ghost"
            >
              Cancel
            </button>
            <button 
              onClick={confirmDelete} 
              disabled={deleting}
              className="px-6 py-2.5 rounded-lg bg-red-500 hover:bg-red-600 text-white font-semibold flex items-center gap-2 transition-all shadow-[0_4px_14px_0_rgba(239,68,68,0.35)]"
            >
              {deleting ? <span className="w-4 h-4 rounded-full border-2 border-white/50 border-t-white animate-spin" /> : <Trash2 className="w-4 h-4" />}
              Delete
            </button>
          </div>
        )}
      >
        <div className="flex flex-col items-center text-center space-y-4">
          <div className="w-16 h-16 rounded-full bg-red-500/10 border border-red-500/20 flex items-center justify-center mb-2">
            <AlertTriangle className="w-8 h-8 text-red-500" />
          </div>
          <div>
            <p className="text-white font-semibold text-lg">Are you sure?</p>
            <p className="text-slate-400 text-sm mt-1">
              You are about to delete <span className="font-medium break-words text-white">&quot;{tunnelToDelete?.name}&quot;</span>.
              This action cannot be undone and will disconnect any applications linked to this tunnel.
            </p>
          </div>
        </div>
      </Modal>
    </AppLayout>
  );
}
