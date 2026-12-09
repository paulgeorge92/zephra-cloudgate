'use client';

import { requireActionSuccess, toast } from '@/lib/toast';

import { useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import AppLayout from '@/components/layout/AppLayout';
import { getGatewayList, previewGatewayListChange, updateGatewayList, updateGatewayListDetails } from '@/lib/api';
import { checkReusableListEntry, reusableListEntryKey } from '@shared/reusable-list-entry';
import type { ReusableList, ReusableListChange, ReusableListChangePreview } from '@shared/types';
import {
  Database,
  ChevronLeft,
  Calendar,
  Edit2,
  RefreshCw,
  Trash2,
  Plus,
  Search,
  X,
  Check,
  Info,
  Mail,
  Globe,
  Network,
  HardDrive,
  Link as LinkIcon
} from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import ResourceDeletionModal from '@/components/cloudflare/ResourceDeletionModal';
import ReusableListChangeModal from '@/components/cloudflare/ReusableListChangeModal';
import ManageInCloudflare, { useCloudflareAccountId } from '@/components/cloudflare/ManageInCloudflare';

export default function ListDetailPage() {
  const { id } = useParams<{ id: string }>();
  const accountId = useCloudflareAccountId();
  const router = useRouter();

  const [list, setList] = useState<ReusableList | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

  // Editing metadata
  const [isEditingMetadata, setIsEditingMetadata] = useState(false);
  const [editName, setEditName] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [isSavingMetadata, setIsSavingMetadata] = useState(false);

  // Item management
  const [showAddModal, setShowAddModal] = useState(false);
  const [newItemValue, setNewItemValue] = useState('');
  const [newItemDesc, setNewItemDesc] = useState('');
  const [isAddingItem, setIsAddingItem] = useState(false);
  const [entryError, setEntryError] = useState('');
  const [reviewChange, setReviewChange] = useState<{ change: ReusableListChange; preview?: ReusableListChangePreview }>();

  // Deletion state
  const [showDeleteListModal, setShowDeleteListModal] = useState(false);

  const fetchData = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await getGatewayList(id);
      if (!res.data.success || res.data.result?.id !== id) {
        throw new Error(res.data.message || 'Failed to fetch list details');
      }
      const data = res.data.result;
      setList(data);
      setEditName(data?.name || '');
      setEditDesc(data?.description || '');
    } catch (err: any) {
      console.error('Fetch error:', err);
      setError(err.message || 'Could not load list details.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (id) fetchData();
  }, [id]);

  const handleSaveMetadata = async () => {
    setIsSavingMetadata(true);
    try {
      const { data } = await updateGatewayListDetails(id, {
        name: editName,
        description: editDesc,
      });
      requireActionSuccess(data, 'Could not save Gateway list details.');
      if (data.result?.id !== id) throw new Error('Cloudflare did not confirm the saved list details.');
      toast.success('Gateway list details saved.');
      setList(data.result);
      setEditName(data.result.name);
      setEditDesc(data.result.description ?? '');
      setIsEditingMetadata(false);
    } catch (error) {
      toast.failure(error, 'Could not update list details.');
    } finally {
      setIsSavingMetadata(false);
    }
  };

  const handleAddItem = async () => {
    if (!list || isAddingItem) return;
    const checked = checkReusableListEntry(list.type, newItemValue);
    if ('error' in checked) { setEntryError(checked.error); return; }
    if (list.items?.some(item => reusableListEntryKey(list.type, item.value) === checked.key)) {
      setEntryError('This value is already in the list.');
      return;
    }
    setIsAddingItem(true);
    const change = { append: [{ value: checked.value, description: newItemDesc.trim() }] };
    try {
      const { data } = await previewGatewayListChange(id, change);
      if (!data.success || !data.result?.confirmation) throw new Error(data.message || 'CloudGate could not check the list change.');
      if (data.result.references.length) {
        setShowAddModal(false);
        setReviewChange({ change, preview: data.result });
        return;
      }
      const saved = await updateGatewayList(id, { ...change, confirmation: data.result.confirmation });
      if (!saved.data.success || saved.data.result?.id !== id) throw new Error(saved.data.message || 'Cloudflare could not confirm the list change.');
      completeEntryChange(saved.data.result, false);
    } catch (error) {
      toast.failure(error, 'Could not add item.');
    } finally {
      setIsAddingItem(false);
    }
  };

  function completeEntryChange(saved: ReusableList, removal: boolean) {
    setList(saved);
    setReviewChange(undefined);
    setShowAddModal(false);
    if (!removal) {
      setNewItemValue('');
      setNewItemDesc('');
      setEntryError('');
    }
    toast.success(removal ? 'List item removed.' : 'List item added.');
  }

  const formatType = (type: string) => {
    if (!type) return 'Unknown';
    return type
      .replace(/_/g, ' ')
      .split(' ')
      .map(word => word.charAt(0).toUpperCase() + word.slice(1))
      .join(' ');
  };

  const formatDate = (dateStr: string) => {
    if (!dateStr) return 'N/A';
    return new Date(dateStr).toLocaleString('en-in',{dateStyle: 'medium', timeStyle: 'short', hour12: false});
  };

  const getListConfig = (type: string) => {
    const configs: Record<string, { icon: any, color: string, bg: string }> = {
      email: { icon: Mail, color: 'text-emerald-500', bg: 'bg-emerald-500/10 border-emerald-500/20' },
      domain: { icon: Globe, color: 'text-purple-500', bg: 'bg-purple-500/10 border-purple-500/20' },
      ip: { icon: Network, color: 'text-blue-500', bg: 'bg-blue-500/10 border-blue-500/20' },
      serial: { icon: HardDrive, color: 'text-orange-500', bg: 'bg-orange-500/10 border-orange-500/20' },
      url: { icon: LinkIcon, color: 'text-cyan-500', bg: 'bg-cyan-500/10 border-cyan-500/20' },
    };
    return configs[type?.toLowerCase()] || { icon: Database, color: 'text-slate-500', bg: 'bg-slate-500/10 border-slate-500/20' };
  };

  if (loading || (list && list.id !== id && !error)) {
    return (
      <AppLayout>
        <div className="flex flex-col items-center justify-center py-40">
          <RefreshCw className="w-12 h-12 text-blue-500 animate-spin mb-4" />
          <p className="text-slate-500 animate-pulse">Loading list content...</p>
        </div>
      </AppLayout>
    );
  }

  if (error || !list) {
    return (
      <AppLayout>
        <div className="glass-panel p-12 text-center">
          <Database className="w-16 h-16 text-red-500 mx-auto mb-6 opacity-20" />
          <h2 className="text-2xl font-bold text-white mb-4">Error Loading List</h2>
          <p className="text-slate-400 mb-8 max-w-md mx-auto">{error || 'The requested list could not be found.'}</p>
          <button onClick={() => router.push('/lists')} className="btn-orange flex items-center gap-2 mx-auto">
            <ChevronLeft className="w-4 h-4" /> Back to Lists
          </button>
        </div>
      </AppLayout>
    );
  }

  const filteredItems = (list.items || []).filter(item =>
    item.value.toLowerCase().includes(searchQuery.toLowerCase()) ||
    (item.description || '').toLowerCase().includes(searchQuery.toLowerCase())
  );

  return (
    <AppLayout>
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-8">
        <div className="flex min-w-0 items-center gap-3 sm:gap-4">
          <button onClick={() => router.back()} aria-label="Go back" className="shrink-0 rounded-lg bg-white/5 p-2 text-slate-400 transition-colors hover:bg-white/10">
            <ChevronLeft className="w-5 h-5" />
          </button>
          <div className="flex min-w-0 items-center gap-3">
            {(() => {
              const cfg = getListConfig(list.type);
              const Icon = cfg.icon;
              return (
                <div className={`flex size-10 shrink-0 items-center justify-center rounded-xl border ${cfg.bg}`}>
                  <Icon className={`w-6 h-6 ${cfg.color}`} />
                </div>
              );
            })()}
            <div className="min-w-0">
              {isEditingMetadata ? (
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    className="min-w-0 flex-1 rounded-lg border border-[#f38020]/30 bg-white/5 px-2 py-1 text-base font-bold text-white outline-none sm:text-xl"
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    autoFocus
                  />
                  <button onClick={handleSaveMetadata} disabled={isSavingMetadata} className="p-1.5 rounded-lg bg-emerald-500/20 text-emerald-400 hover:bg-emerald-500/30">
                    {isSavingMetadata ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
                  </button>
                  <button onClick={() => { setIsEditingMetadata(false); setEditName(list.name); }} className="p-1.5 rounded-lg bg-red-500/20 text-red-400 hover:bg-red-500/30">
                    <X className="w-4 h-4" />
                  </button>
                </div>
              ) : (
                <div className="flex items-center gap-2">
                  <h1 className="min-w-0 text-2xl font-bold break-words text-white">{list.name}</h1>
                  <button onClick={() => setIsEditingMetadata(true)} className="p-1 rounded text-slate-500 hover:text-white transition-colors">
                    <Edit2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-slate-500">
                <span>{formatType(list.type)}</span>
                <span className="font-mono break-all">{list.id}</span>
              </div>
            </div>
          </div>
        </div>
        <div className="flex flex-wrap gap-3">
          <ManageInCloudflare accountId={accountId} target={{ kind: 'list', id: list.id }} />
          <button
            onClick={() => setShowDeleteListModal(true)}
            className="px-4 py-2 rounded-xl border border-red-500/20 bg-red-500/5 text-red-500 font-bold hover:bg-red-500/10 transition-all flex items-center gap-2 cursor-pointer"
          >
            <Trash2 className="w-4 h-4" />
            Delete List
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-4 gap-8">
        {/* Left Column: Metadata & Stats */}
        <div className="lg:col-span-1 space-y-6">
          <div className="glass-panel p-6 shadow-[0_8px_32px_rgba(37,99,235,0.1)]">
            <h3 className="text-sm font-bold text-slate-500 uppercase tracking-widest mb-6 border-b border-white/5 pb-2">Information</h3>

            <div className="space-y-4">
              <div>
                <label className="text-[10px] font-bold text-slate-600 uppercase">Description</label>
                {isEditingMetadata ? (
                  <textarea
                    className="w-full mt-2 bg-white/5 border border-[#f38020]/30 rounded-lg p-2 text-sm text-slate-300 outline-none h-24"
                    value={editDesc}
                    onChange={(e) => setEditDesc(e.target.value)}
                    placeholder="Enter list description..."
                  />
                ) : (
                  <p className="text-sm text-slate-300 mt-1 leading-relaxed">
                    {list.description || 'No description provided.'}
                  </p>
                )}
              </div>

              <div className="pt-4 border-t border-white/5 grid grid-cols-1 gap-4">
                <div className="flex items-center gap-3">
                  <div className="p-2 rounded-lg bg-blue-500/10 text-blue-500">
                    <Calendar className="w-4 h-4" />
                  </div>
                  <div>
                    <div className="text-[10px] font-bold text-slate-500 uppercase">Created</div>
                    <div className="text-xs text-slate-400">{formatDate(list.created_at)}</div>
                  </div>
                </div>
                <div className="flex items-center gap-3">
                  <div className="p-2 rounded-lg bg-orange-500/10 text-orange-500">
                    <RefreshCw className="w-4 h-4" />
                  </div>
                  <div>
                    <div className="text-[10px] font-bold text-slate-500 uppercase">Last Sync</div>
                    <div className="text-xs text-slate-400">{formatDate(list.updated_at)}</div>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div className="glass-panel p-6 bg-linear-to-br from-blue-500/5 to-transparent">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-sm font-bold text-white uppercase tracking-wider">Entries</h3>
              <span className="px-2 py-0.5 rounded-full bg-blue-500/20 text-blue-400 text-[10px] font-bold font-mono">
                {list.count || 0}
              </span>
            </div>
            <div className="w-full bg-white/5 h-2 rounded-full overflow-hidden">
              <div className="h-full bg-blue-500 shadow-[0_0_10px_rgba(59,130,246,0.5)]" style={{ width: '100%' }}></div>
            </div>
            <p className="text-[10px] text-slate-500 mt-3 flex items-center gap-1.5">
              <Info className="w-3 h-3" />
              Reusable lists can be used in Access and Gateway policies.
            </p>
          </div>
        </div>

        {/* Right Column: Items management */}
        <div className="min-w-0 space-y-6 lg:col-span-3">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="relative min-w-0 flex-[1_1_16rem] sm:max-w-96">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-500" />
              <input
                type="text"
                placeholder="Search items in this list..."
                className="w-full bg-white/5 border border-white/10 rounded-xl py-2 pl-10 pr-4 text-sm text-white focus:outline-none focus:border-blue-500/50 transition-colors"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>
            <button onClick={() => setShowAddModal(true)} className="btn-orange w-full md:w-auto flex items-center gap-2 justify-center">
              <Plus className="w-4 h-4" /> Add Entry
            </button>
          </div>

          <div role="region" aria-label="Reusable list entries table" tabIndex={0} className="glass-panel overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-white/10 bg-white/2">
                  <th className="px-6 py-3 text-[10px] font-bold text-slate-500 uppercase tracking-widest">Value</th>
                  <th className="px-6 py-3 text-[10px] font-bold text-slate-500 uppercase tracking-widest">Entry Item Description</th>
                  <th className="px-6 py-3 text-[10px] font-bold text-slate-500 uppercase tracking-widest">Added</th>
                  <th className="px-6 py-3 text-[10px] font-bold text-slate-500 uppercase tracking-widest text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {filteredItems.length > 0 ? (
                  filteredItems.map(item => (
                    <tr key={item.value} className="group hover:bg-white/2 transition-colors">
                      <td className="px-6 py-4">
                        <span className="inline-flex items-center px-3 py-1.5 rounded-lg bg-blue-500/10 border border-blue-500/20 text-sm font-medium text-blue-400">
                          {item.value}
                        </span>
                      </td>
                      <td className="px-6 py-4">
                        <span className="text-sm text-slate-400 line-clamp-1">
                          {item.description || <span className="text-slate-700 italic">No description</span>}
                        </span>
                      </td>
                      <td className="px-6 py-4">
                        <span className="text-xs text-slate-500">{formatDate(item.created_at)}</span>
                      </td>
                      <td className="px-6 py-4 text-right">
                        <button
                          aria-label={'Remove ' + item.value}
                          onClick={() => setReviewChange({ change: { remove: [item.value] } })}
                          className="rounded-lg p-2 text-slate-500 transition-colors hover:bg-red-500/10 hover:text-red-500"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td colSpan={4} className="px-6 py-20 text-center text-slate-600 font-medium italic">
                      {searchQuery ? `No items found matching "${searchQuery}"` : 'No items in this list.'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Add Item Modal */}
      {showAddModal && <Modal
        isOpen
        onClose={() => { if (!isAddingItem) setShowAddModal(false); }}
        title={`Add Entry to ${list.name}`}
        maxWidth="sm"
        footer={
          <div className="flex justify-end gap-3 w-full">
            <button onClick={() => setShowAddModal(false)} disabled={isAddingItem} className="btn-ghost">Cancel</button>
            <button
              onClick={handleAddItem}
              disabled={isAddingItem || !newItemValue}
              className="btn-orange flex items-center gap-2"
            >
              {isAddingItem ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
              Add to List
            </button>
          </div>
        }
      >
        <div className="space-y-4">
          <div>
            <label htmlFor="gateway-list-entry-value" className="block text-[10px] font-bold text-slate-500 uppercase mb-1.5 ml-1">{formatType(list.type)} value</label>
            <input
              id="gateway-list-entry-value"
              type="text"
              className="w-full bg-white/5 border border-white/10 rounded-xl px-4 py-2.5 text-white focus:outline-none focus:border-blue-500/50"
              value={newItemValue}
              onChange={(e) => { setNewItemValue(e.target.value); setEntryError(''); }}
              disabled={isAddingItem}
              aria-invalid={!!entryError}
              aria-describedby={entryError ? 'gateway-list-entry-error' : undefined}
            />
            {entryError && <p id="gateway-list-entry-error" role="alert" className="mt-2 text-sm text-amber-300">{entryError}</p>}
          </div>
          <div>
            <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1.5 ml-1">Entry Description (Optional)</label>
            <input
              type="text"
              className="w-full bg-white/5 border border-white/10 rounded-xl px-4 py-2.5 text-white focus:outline-none focus:border-blue-500/50"
              value={newItemDesc}
              onChange={(e) => setNewItemDesc(e.target.value)}
              disabled={isAddingItem}
              placeholder="e.g. Sales team member"
            />
          </div>
          <div className="p-3 rounded-lg bg-blue-500/10 border border-blue-500/20 flex gap-3">
            <Info className="w-5 h-5 text-blue-500 shrink-0" />
            <p className="text-xs text-slate-400">
              You are adding a new entry to a <strong>{formatType(list.type)}</strong>. Ensure the value format matches the list type.
            </p>
          </div>
        </div>
      </Modal>}

      {reviewChange && <ReusableListChangeModal id={id} change={reviewChange.change} initialPreview={reviewChange.preview}
        onClose={() => setReviewChange(undefined)} onSaved={saved => completeEntryChange(saved, !!reviewChange.change.remove?.length)} />}

      {showDeleteListModal && (
        <ResourceDeletionModal key={id as string} kind="list" id={id as string}
          onClose={() => setShowDeleteListModal(false)}
          onDeleted={() => { router.push('/lists'); }} />
      )}
    </AppLayout>
  );
}
