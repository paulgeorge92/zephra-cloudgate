'use client';

import { useEffect, useState, Suspense } from 'react';
import AppLayout from '@/components/layout/AppLayout';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import AddApplicationModal from '@/components/applications/AddApplicationModal';
import EditApplicationModal from '@/components/applications/EditApplicationModal';
import { getApplicationRecovery, getApplications, retryApplicationRecovery } from '@/lib/api';
import { requireActionSuccess, toast } from '@/lib/toast';
import { Plus, Globe, Lock, Server, ShieldCheck, ExternalLink, Pencil, Trash2, Layers } from 'lucide-react';
import DeleteApplicationModal from '@/components/applications/DeleteApplicationModal';
import type { Application, ApplicationRecovery, Tunnel } from '@shared/types';

const exposureConfig: Record<string, { label: string; color: string; icon: any; glow: string }> = {
  LOCAL: { label: 'Local', color: 'text-slate-300', icon: Server, glow: 'border-slate-500/30 bg-slate-500/10' },
  PUBLIC: { label: 'Public', color: 'text-green-400', icon: Globe, glow: 'border-green-500/30 bg-green-500/10' },
  PUBLIC_WITH_ACCESS: { label: 'Protected', color: 'text-blue-400', icon: ShieldCheck, glow: 'border-blue-500/30 bg-blue-500/10' },
  WARP: { label: 'Private (WARP)', color: 'text-[#f38020]', icon: Lock, glow: 'border-[#f38020]/30 bg-[#f38020]/10' },
};

function ApplicationsContent() {
  const [apps, setApps] = useState<(Application & { tunnel?: Tunnel })[]>([]);
  const [showModal, setShowModal] = useState(false);
  const [loading, setLoading] = useState(true);
  const [recovery, setRecovery] = useState<ApplicationRecovery | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [recoveryMessage, setRecoveryMessage] = useState('');
  const searchParams = useSearchParams();
  const initialTunnelId = searchParams.get('tunnelId') || undefined;

  // Modal state
  const [appToDelete, setAppToDelete] = useState<Application | null>(null);
  const [appToEdit, setAppToEdit] = useState<Application | null>(null);

  const fetchApps = async () => {
    setLoading(true);
    try {
      const res = await getApplications();
      const apps = res.data.result || []
      setApps(apps);
    } catch (error) {
      console.log(error);
      setApps([]);
    }
    finally {
      setLoading(false);
    }
  };

  const fetchRecovery = async () => {
    try {
      setRecovery((await getApplicationRecovery()).data.result ?? null);
      setRecoveryMessage('');
    } catch {
      setRecoveryMessage('CloudGate could not load application recovery. Refresh the page to check again.');
    }
  };

  const retryRecovery = async () => {
    if (!recovery || retrying) return;
    setRetrying(true);
    try {
      const { data } = await retryApplicationRecovery(recovery.id);
      requireActionSuccess(data, 'CloudGate could not retry the rollback.');
      toast.success('Application rollback completed.');
      void fetchApps();
    } catch (error) {
      toast.failure(error, 'CloudGate could not retry the rollback.');
    } finally {
      await fetchRecovery();
      setRetrying(false);
    }
  };

  useEffect(() => {
    fetchApps();
    void fetchRecovery();
    if (searchParams.get('add') === 'true') {
      setShowModal(true);
    }
  }, [searchParams]);


  return (
    <>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4 sm:mb-8">
        <div>
          <h1 className="text-2xl font-bold text-white">Applications</h1>
          <p className="text-slate-400 text-sm mt-1">Manage local and published applications</p>
        </div>
        <button onClick={() => setShowModal(true)} className="btn-orange">
          <Plus className="w-4 h-4" /> Add Application
        </button>
      </div>

      {(recovery || recoveryMessage) && (
        <section aria-label="Application recovery" className="glass-panel mb-6 border border-amber-500/30 p-5">
          {recovery && (
            <>
              <h2 className="font-semibold text-white">Rollback pending for {recovery.applicationName}</h2>
              <p className="mt-2 text-sm text-slate-300">{recovery.failure || 'An application change was interrupted. Retry to restore the previous configuration.'}</p>
              <ul className="mt-3 space-y-1 text-sm text-slate-300">
                {recovery.steps.map((step, index) => (
                  <li key={index}><span className={step.restored ? 'text-emerald-400' : 'text-amber-400'}>
                    {step.restored ? 'Restored' : 'Pending'}
                  </span> · {step.label}</li>
                ))}
              </ul>
              <button onClick={() => void retryRecovery()} disabled={retrying} className="btn-orange mt-4 disabled:opacity-50">
                {retrying ? 'Retrying…' : 'Retry rollback'}
              </button>
            </>
          )}
          {recoveryMessage && <p role="status" className="mt-2 text-sm text-slate-300">{recoveryMessage}</p>}
        </section>
      )}

      {loading ? (
        <div className="flex items-center justify-center h-64 w-full">
          <div className="w-10 h-10 rounded-full border-4 border-[#f38020] border-t-transparent animate-spin" />
        </div>
      ) : apps.length === 0 ? (
        <div className="glass-panel p-16 text-center w-full">
          <Layers className="w-16 h-16 text-slate-600 mx-auto mb-4" />
          <h3 className="text-lg font-semibold text-white mb-2">No applications yet</h3>
          <p className="text-slate-500 text-sm mb-6">Add a local application or publish one through Cloudflare.</p>
          <button onClick={() => setShowModal(true)} className="btn-orange">
            <Plus className="w-4 h-4" /> Add First Application
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5 w-full">
          {apps.map((app) => {
            const cfg = exposureConfig[app.exposureType] || exposureConfig.PUBLIC;
            const Icon = cfg.icon;
            return (
              <article
                key={app.id}
                className="glass-panel relative p-6 transition-all hover:border-[#f38020]/30"
              >
                <div className={`absolute top-3 right-3 flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1 rounded-full border ${cfg.glow} ${cfg.color}`}>
                  <Icon className="w-3 h-3" /> {cfg.label}
                </div>

                <div className="flex items-center gap-4 mb-4">
                  {app.logoUrl ? (
                    <img src={app.logoUrl} alt="" className="w-12 h-12 rounded-xl object-cover border border-white/10" />
                  ) : (
                    <div className="w-12 h-12 rounded-xl bg-white/5 border border-white/10 flex items-center justify-center text-2xl">
                      📦
                    </div>
                  )}
                  <div className="min-w-0">
                    <h3 className="font-semibold text-white truncate">
                      <Link href={`/applications/${app.id}`}
                        className="after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-2 focus-visible:after:ring-[#f38020]">
                        {app.name}
                        {app.deletionPending && <span className="ml-2 text-xs text-amber-300">Cleanup pending</span>}
                      </Link>
                    </h3>
                    {!!app.publicUrl?.length && (
                      <div className="flex items-center gap-2 mt-0.5 text-xs text-slate-400">
                        <a href={/^https?:\/\//i.test(app.publicUrl[0]) ? app.publicUrl[0] : `https://${app.publicUrl[0]}`} target="_blank"
                          rel="noopener noreferrer"
                          className="relative z-10 flex min-w-0 items-center gap-1 hover:text-[#f38020] transition-colors">
                          <span className="truncate">{app.publicUrl[0]}</span> <ExternalLink className="w-3 h-3 shrink-0" />
                        </a>
                        {app.publicUrl.length > 1 && <span className="shrink-0">+{app.publicUrl.length - 1} more</span>}
                      </div>
                    )}
                  </div>
                </div>

                <div className="bg-black/20 rounded-lg px-3 py-2 mb-4">
                  {
                    /^https?:\/\//i.test(app.destinationUrl) ?
                      <a href={app.destinationUrl} className="relative z-10 flex items-center gap-1 mt-0.5 text-xs text-slate-400 hover:text-[#f38020] transition-colors truncate">
                        {app.destinationUrl}
                        <ExternalLink className="w-3 h-3 shrink-0" />
                      </a> :
                    <p className="text-xs text-slate-500 font-mono truncate">{app.destinationUrl || '-'}</p>
                  }
                </div>

                {app.tunnel && (
                  <p className="text-xs text-slate-500 flex items-center gap-1 mb-4">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 inline-block" />
                    via {app.tunnel.name}
                  </p>
                )}

                <div className="flex items-center justify-end gap-2 pt-3 border-t border-white/5">
                  <button type="button" disabled={app.deletionPending} aria-label={`Edit ${app.name}`} onClick={() => setAppToEdit(app)}
                    className="relative z-10 flex items-center gap-2 rounded-lg px-3 py-2 text-sm text-slate-300 transition-colors hover:bg-[#f38020]/10 hover:text-[#f38020]">
                    <Pencil className="w-4 h-4" /> Edit
                  </button>
                  <button type="button" aria-label={`Delete ${app.name}`} onClick={() => setAppToDelete(app)}
                    className="relative z-10 text-slate-500 hover:text-red-400 p-2 rounded-lg hover:bg-red-500/10 transition-all">
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {showModal && (
        <AddApplicationModal
          onClose={() => setShowModal(false)}
          onCreated={() => { setShowModal(false); fetchApps(); }}
          onSaveFailed={() => void fetchRecovery()}
          initialTunnelId={initialTunnelId || undefined}
        />
      )}

      {appToEdit && (
        <EditApplicationModal key={appToEdit.id} app={appToEdit} onClose={() => setAppToEdit(null)}
          onSaved={() => { setAppToEdit(null); void fetchApps(); }}
          onSaveFailed={() => void fetchRecovery()}
        />
      )}

      {appToDelete && <DeleteApplicationModal key={appToDelete.id} app={appToDelete}
        onClose={() => { setAppToDelete(null); void fetchApps(); }}
        onDeleted={() => { setAppToDelete(null); void fetchApps(); }} />}
    </>
  );
}

export default function ApplicationsPage() {
  return (
    <AppLayout>
      <Suspense fallback={<div className="flex items-center justify-center h-64"><div className="w-10 h-10 rounded-full border-4 border-[#f38020] border-t-transparent animate-spin" /></div>}>
        <ApplicationsContent />
      </Suspense>
    </AppLayout>
  );
}
