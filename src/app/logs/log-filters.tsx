import { Combobox } from '@base-ui/react/combobox';
import { Dialog } from '@base-ui/react/dialog';
import { Check, ChevronDown, Filter, X } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { gatewayLogActions, type GatewayLogAction, type GatewayLogFilters, type GatewayLogLabels } from '@shared/types';
import { Select, SelectContent, SelectItem, SelectPortal, SelectTrigger } from '@/components/ui/select';
import { getUsers } from '@/lib/api';
import { LogAction } from './log-ui';

export const noLogFilters: GatewayLogFilters = { actions: [], email: '' };

type FilterOption = { value: string; label: string };

async function loadUsers(signal: AbortSignal) {
  const options = new Map<string, FilterOption>();
  let totalPages = 1;
  for (let page = 1; page <= totalPages; page += 1) {
    const { data } = await getUsers(page, 100, signal);
    if (!data.success || !Array.isArray(data.result)) throw new Error('CloudGate could not load the Users list.');
    totalPages = data.result_info?.total_pages ?? page;
    for (const user of data.result) {
      const email = user.email.trim().toLowerCase();
      if (email) options.set(email, { value: email, label: user.name ? `${user.name} · ${email}` : email });
    }
  }
  return [...options.values()].sort((a, b) => a.label.localeCompare(b.label));
}

function labelOptions(resources: { id: string; name: string }[]) {
  const occurrences = new Map<string, number>();
  for (const { name } of resources) occurrences.set(name, (occurrences.get(name) ?? 0) + 1);
  return resources.map(({ id, name }) => ({
    value: id, label: (occurrences.get(name) ?? 0) > 1 ? `${name} · ${id}` : name,
  })).sort((a, b) => a.label.localeCompare(b.label));
}

function SearchFilter({ label, placeholder, items, value, onChange }: {
  label: string; placeholder: string; items: FilterOption[]; value?: string; onChange: (value: string) => void;
}) {
  const labelId = useId();
  const all = { value: '', label: placeholder };
  const selected = value ? items.find(item => item.value === value) ?? { value, label: value } : all;
  const choices = [all, ...items];
  if (value && !items.some(item => item.value === value)) choices.push(selected);

  return <div className="grid min-w-0 gap-1.5 text-sm text-slate-200">
    <span id={labelId}>{label}</span>
    <Combobox.Root items={choices} value={selected} modal={false}
      isItemEqualToValue={(item, selection) => item.value === selection.value}
      onValueChange={option => onChange(option?.value ?? '')}>
      <Combobox.Trigger aria-labelledby={labelId} className="input-glass flex min-h-10 min-w-0 items-center justify-between gap-2 px-3 py-2 text-left text-sm">
        <span className="min-w-0 truncate">{selected.label}</span>
        <ChevronDown aria-hidden size={16} className="shrink-0 text-slate-400" />
      </Combobox.Trigger>
      <Combobox.Portal>
        <Combobox.Positioner sideOffset={4} align="start" className="z-60 w-[var(--anchor-width)] max-w-[var(--available-width)]">
          <Combobox.Popup className="flex max-h-[min(18rem,var(--available-height))] flex-col overflow-hidden rounded-xl border border-orange-400/25 bg-[#111216] p-1 shadow-xl">
            <Combobox.Input aria-label={`Search ${label.toLowerCase()}`} placeholder={`Search ${label.toLowerCase()}`}
              autoComplete="off" className="input-glass shrink-0 px-3 py-2 text-sm" />
            <Combobox.Empty className="px-3 py-2 text-xs text-slate-400 empty:hidden">No matches</Combobox.Empty>
            <Combobox.List className="min-h-0 overflow-y-auto overscroll-contain py-1 empty:hidden">
              {(item: FilterOption) => <Combobox.Item key={item.value} value={item}
                className="flex cursor-default items-center justify-between gap-2 rounded-md px-3 py-2 text-xs text-slate-200 data-[highlighted]:bg-orange-400/15">
                <span className="min-w-0 break-words">{item.label}</span>
                <Combobox.ItemIndicator className="shrink-0"><Check aria-hidden size={14} className="text-orange-300" /></Combobox.ItemIndicator>
              </Combobox.Item>}
            </Combobox.List>
          </Combobox.Popup>
        </Combobox.Positioner>
      </Combobox.Portal>
    </Combobox.Root>
  </div>;
}

export default function LogFilters({ filters, labels, onApply }: {
  filters: GatewayLogFilters; labels: GatewayLogLabels; onApply: (filters: GatewayLogFilters) => void;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<GatewayLogFilters>(noLogFilters);
  const [users, setUsers] = useState<FilterOption[] | 'error'>();
  const filterCount = filters.actions.length + [filters.email, filters.deviceId, filters.policyId].filter(Boolean).length;
  const devices = labelOptions(labels.devices);
  const policies = labelOptions(labels.policies);

  useEffect(() => {
    if (!open || users !== undefined) return;
    const controller = new AbortController();
    void loadUsers(controller.signal).then(options => {
      if (!controller.signal.aborted) setUsers(options);
    }).catch(() => {
      if (!controller.signal.aborted) setUsers('error');
    });
    return () => controller.abort();
  }, [open, users]);

  return <div className="flex min-w-0 flex-wrap items-center gap-2">
    <Dialog.Root open={open} onOpenChange={value => { if (value) setDraft(filters); setOpen(value); }}>
      <Dialog.Trigger className="btn-ghost inline-flex items-center gap-2 px-3 py-2 text-xs">
        <Filter size={15} aria-hidden /> Filters
        {filterCount > 0 && <span className="text-orange-300">{filterCount}</span>}
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm" />
        <Dialog.Popup className="glass-panel fixed left-1/2 top-1/2 z-50 max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 overflow-y-auto bg-[#111216] p-4 shadow-2xl sm:p-5">
          <div className="mb-2 flex items-center justify-between gap-3">
            <Dialog.Title className="text-lg font-semibold text-white">Traffic filters</Dialog.Title>
            <Dialog.Close aria-label="Close filters" className="rounded-lg p-2 text-slate-400 hover:bg-white/8 hover:text-white"><X aria-hidden size={16} /></Dialog.Close>
          </div>
          <Dialog.Description className="text-sm text-slate-400">Apply these filters to charts, rankings, and events.</Dialog.Description>
          <form className="mt-4 space-y-3" onSubmit={event => {
            event.preventDefault();
            onApply({ ...draft, actions: gatewayLogActions.filter(action => draft.actions.includes(action)) });
            setOpen(false);
          }}>
            <SearchFilter label="User" placeholder="All users" items={Array.isArray(users) ? users : []} value={draft.email}
              onChange={email => setDraft(previous => ({ ...previous, email }))} />
            {users === 'error' && <button type="button" className="text-xs text-amber-300 underline" onClick={() => setUsers(undefined)}>Retry loading users</button>}
            {users === undefined && <p role="status" className="text-xs text-slate-400">Loading users…</p>}
            <SearchFilter label="Device" placeholder="All devices" items={devices} value={draft.deviceId}
              onChange={deviceId => setDraft(previous => ({ ...previous, deviceId: deviceId || undefined }))} />
            <SearchFilter label="Policy" placeholder="All policies" items={policies} value={draft.policyId}
              onChange={policyId => setDraft(previous => ({ ...previous, policyId: policyId || undefined }))} />
            <div className="grid gap-1.5 text-sm text-slate-200">
              <span>Actions</span>
              <Select<GatewayLogAction, true> multiple modal={false} value={draft.actions}
                onValueChange={actions => setDraft(previous => ({ ...previous, actions }))}>
                <SelectTrigger aria-label="Actions" className="min-h-10 px-3 py-2 text-sm">
                  {draft.actions.length ? draft.actions.join(', ') : 'All actions'}
                </SelectTrigger>
                <SelectPortal>
                  <SelectContent className="z-60">
                    {gatewayLogActions.map(action => <SelectItem key={action} value={action}><LogAction action={action} /></SelectItem>)}
                  </SelectContent>
                </SelectPortal>
              </Select>
            </div>
            <div className="flex flex-wrap justify-between gap-3 pt-1">
              <button type="button" onClick={() => setDraft(noLogFilters)} className="btn-ghost px-3 py-2 text-sm">Reset</button>
              <button type="submit" className="btn-orange px-3 py-2 text-sm">Apply filters</button>
            </div>
          </form>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
    {filterCount > 0 && <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-slate-300" aria-label="Applied traffic filters">
      {filters.actions.map(action => <span key={action} className="rounded-full bg-white/6 px-2.5 py-1"><LogAction action={action} /></span>)}
      {[
        filters.email,
        filters.deviceId && (labels.devices.find(device => device.id === filters.deviceId)?.name ?? filters.deviceId),
        filters.policyId && (labels.policies.find(policy => policy.id === filters.policyId)?.name ?? 'Unknown policy'),
      ].map((label, index) => label && <span key={index} className="max-w-full break-all rounded-full bg-white/6 px-2.5 py-1">{label}</span>)}
      <button type="button" onClick={() => onApply(noLogFilters)} className="px-2 py-1 text-orange-300 underline-offset-4 hover:underline">Clear filters</button>
    </div>}
  </div>;
}
