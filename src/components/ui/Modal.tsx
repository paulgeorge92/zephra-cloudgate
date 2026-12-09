'use client';

import type { ReactNode } from 'react';
import { Dialog } from '@base-ui/react/dialog';
import { X } from 'lucide-react';
import { cn } from '@/lib/utils';

interface ModalProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  headerContent?: ReactNode;
  footer?: ReactNode;
  maxWidth?: 'sm' | 'md' | 'lg' | 'xl' | '2xl';
}

const maxWidthClasses = {
  sm: 'max-w-sm',
  md: 'max-w-md',
  lg: 'max-w-lg',
  xl: 'max-w-xl',
  '2xl': 'max-w-2xl',
};

export function Modal({ isOpen, onClose, title, children, headerContent, footer, maxWidth = 'md' }: ModalProps) {
  return (
    <Dialog.Root open={isOpen} onOpenChange={open => { if (!open) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm" />
        <Dialog.Popup className={cn(
          'fixed left-1/2 top-1/2 z-50 flex max-h-[calc(100dvh-1rem)] w-[calc(100%-1rem)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-xl border border-white/12 bg-[#111216] shadow-2xl sm:max-h-[calc(100dvh-2rem)] sm:w-[calc(100%-2rem)]',
          maxWidthClasses[maxWidth],
        )}>
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-white/10 px-4 py-2 sm:px-6 sm:py-3">
            <Dialog.Title className="min-w-0 font-bold break-words text-white sm:text-xl">{title}</Dialog.Title>
            <Dialog.Close aria-label="Close" className="flex size-11 shrink-0 items-center justify-center rounded-lg text-slate-400 hover:bg-white/5 hover:text-white">
              <X aria-hidden className="size-5" />
            </Dialog.Close>
          </div>
          {headerContent}
          <div className="min-h-0 overflow-y-auto overscroll-contain p-4 sm:p-6">
            {children}
          </div>
          {footer && (
            <div className="shrink-0 rounded-b-xl border-t border-white/10 bg-white/[0.02] p-3 max-sm:[&>div]:flex-wrap sm:px-6 sm:py-4">
              {footer}
            </div>
          )}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
