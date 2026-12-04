'use client';

import type { ReactNode } from 'react';
import { Toast } from '@base-ui/react/toast';
import { AlertCircle, CheckCircle2, X } from 'lucide-react';
import { toastManager } from '@/lib/toast';

export function ActionToasts({ children }: { children: ReactNode }) {
  return (
    <Toast.Provider toastManager={toastManager} limit={4} timeout={6000}>
      {children}
      <ToastList />
    </Toast.Provider>
  );
}

function ToastList() {
  const { toasts } = Toast.useToastManager();

  return (
    <Toast.Portal>
      <Toast.Viewport
        aria-label="Action notifications"
        className="pointer-events-none fixed inset-x-3 top-3 z-[100] ml-auto flex max-w-sm flex-col gap-2 outline-none sm:inset-x-auto sm:right-5 sm:top-5 sm:w-96"
      >
        {toasts.map(item => {
          const failed = item.type === 'error';
          const Icon = failed ? AlertCircle : CheckCircle2;
          return (
            <Toast.Root key={item.id} toast={item} className="pointer-events-auto rounded-xl border border-white/15 bg-slate-950 text-white shadow-xl data-[limited]:hidden">
              <Toast.Content className="flex items-start gap-3 p-4">
                <Icon aria-hidden="true" className={`mt-0.5 size-5 shrink-0 ${failed ? 'text-red-400' : 'text-emerald-400'}`} />
                <div className="min-w-0 flex-1">
                  <Toast.Title className="text-sm font-semibold" />
                  <Toast.Description className="mt-1 max-h-[35vh] overflow-auto break-words text-sm leading-relaxed text-slate-300" />
                </div>
                <Toast.Close aria-label="Dismiss notification" className="-mr-1 -mt-1 shrink-0 rounded-md p-1.5 text-slate-400 hover:bg-white/10 hover:text-white focus-visible:outline focus-visible:outline-orange-400">
                  <X aria-hidden="true" className="size-4" />
                </Toast.Close>
              </Toast.Content>
            </Toast.Root>
          );
        })}
      </Toast.Viewport>
    </Toast.Portal>
  );
}
