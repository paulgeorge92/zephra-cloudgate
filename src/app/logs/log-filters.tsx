import { Dialog } from '@base-ui/react/dialog';
import { Filter, X } from 'lucide-react';
import { useState } from 'react';
import { gatewayLogActions, type GatewayLogAction, type GatewayLogFilters } from '@shared/types';

export const noLogFilters: GatewayLogFilters = { actions: [], email: '' };

export default function LogFilters({ filters, onApply }: { filters: GatewayLogFilters; onApply: (filters: GatewayLogFilters) => void }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<GatewayLogFilters>(noLogFilters);
  const filtered = filters.actions.length > 0 || !!filters.email;

  function toggle(action: GatewayLogAction, enabled: boolean) {
    setDraft(previous => ({ ...previous, actions: enabled
      ? [...previous.actions, action] : previous.actions.filter(value => value !== action) }));
  }

  return <div className="flex flex-wrap items-center gap-2">
    <Dialog.Root open={open} onOpenChange={value => { if (value) setDraft(filters); setOpen(value); }}>
      <Dialog.Trigger className="btn-ghost inline-flex items-center gap-2 px-3 py-2 text-xs">
        <Filter size={15} aria-hidden /> Filters
        {filtered && <span className="text-orange-300">{filters.actions.length + Number(!!filters.email)}</span>}
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm" />
        <Dialog.Popup className="glass-panel fixed left-1/2 top-1/2 z-50 max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 overflow-y-auto bg-[#111216] p-5 shadow-2xl">
          <div className="mb-2 flex items-center justify-between gap-3">
            <Dialog.Title className="text-lg font-semibold text-white">Traffic filters</Dialog.Title>
            <Dialog.Close aria-label="Close filters" className="rounded-lg p-2 text-slate-400 hover:bg-white/8 hover:text-white"><X aria-hidden size={16} /></Dialog.Close>
          </div>
          <Dialog.Description className="text-sm text-slate-400">Apply these filters to the charts, rankings, and events.</Dialog.Description>
          <form className="mt-4 space-y-4" onSubmit={event => {
            event.preventDefault();
            onApply({ actions: gatewayLogActions.filter(action => draft.actions.includes(action)), email: draft.email.trim().toLowerCase() });
            setOpen(false);
          }}>
            <label className="grid gap-1.5 text-sm text-slate-200">
              User email
              <input type="email" value={draft.email} maxLength={254} className="input-dark" placeholder="user@example.com"
                pattern="[^\s@]+@[^\s@]+\.[^\s@]+"
                onChange={event => setDraft(previous => ({ ...previous, email: event.target.value }))} />
            </label>
            <fieldset className="grid grid-cols-2 gap-2">
              <legend className="mb-2 text-sm text-slate-200">Actions</legend>
              {gatewayLogActions.map(action => <label key={action} className="flex items-center gap-2 rounded-lg border border-white/8 px-2.5 py-2 text-xs text-slate-200">
                <input type="checkbox" className="size-4 shrink-0 accent-orange-400" checked={draft.actions.includes(action)}
                  onChange={event => toggle(action, event.target.checked)} /> {action}
              </label>)}
            </fieldset>
            <div className="flex justify-between gap-3">
              <button type="button" onClick={() => setDraft(noLogFilters)} className="btn-ghost px-3 py-2 text-sm">Reset</button>
              <button type="submit" className="btn-orange px-3 py-2 text-sm">Apply filters</button>
            </div>
          </form>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
    {filtered && <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-300" aria-label="Applied traffic filters">
      {filters.actions.map(action => <span key={action} className="rounded-full bg-white/6 px-2.5 py-1">{action}</span>)}
      {filters.email && <span className="max-w-full break-all rounded-full bg-white/6 px-2.5 py-1">{filters.email}</span>}
      <button type="button" onClick={() => onApply(noLogFilters)} className="px-2 py-1 text-orange-300 underline-offset-4 hover:underline">Clear filters</button>
    </div>}
  </div>;
}
