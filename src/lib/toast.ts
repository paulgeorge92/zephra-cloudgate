'use client';

import { Toast } from '@base-ui/react/toast';
import { isAxiosError } from 'axios';

export const toastManager = Toast.createToastManager();

function messageText(message: unknown) {
  if (typeof message === 'string') return message.trim();
  if (Array.isArray(message)) return message.filter(item => typeof item === 'string').join(' ').trim();
  return '';
}

export const toast = {
  success(message: string) {
    return toastManager.add({ title: 'Success', description: message, type: 'success' });
  },
  error(message: string) {
    return toastManager.add({ title: 'Error', description: message, type: 'error', priority: 'high', timeout: 10000 });
  },
  failure(error: unknown, fallback: string) {
    const message = isAxiosError<{ message?: string }>(error)
      ? messageText(error.response?.data?.message)
      : error instanceof Error ? messageText(error.message) : '';
    return toast.error(message || fallback);
  },
};

export function requireActionSuccess(data: unknown, fallback: string) {
  if (!data || typeof data !== 'object') return;
  const { success, result, message } = data as { success?: boolean; result?: unknown; message?: unknown };
  const nested = result && typeof result === 'object' && 'success' in result ? result : undefined;
  if (success === false || nested?.success === false) {
    const detail = nested && 'message' in nested ? messageText(nested.message) : '';
    throw new Error(messageText(message) || detail || fallback);
  }
}
