'use client';

import { useEffect, useState } from 'react';
import { ExternalLink } from 'lucide-react';
import { getCloudflareAccount } from '@/lib/api';
import { getCloudflareDashboardHref, type CloudflareDashboardTarget } from '@/lib/cloudflare-dashboard';

export function useCloudflareAccountId() {
  const [accountId, setAccountId] = useState<string>();

  useEffect(() => {
    const abort = new AbortController();
    getCloudflareAccount(abort.signal).then(({ data }) => {
      if (!abort.signal.aborted && data.success) setAccountId(data.result?.accountId);
    }).catch(() => {
      // These links only appear when the configured account is available.
    });
    return () => abort.abort();
  }, []);

  return accountId;
}

export default function ManageInCloudflare({ accountId, target }: {
  accountId?: string;
  target: CloudflareDashboardTarget;
}) {
  const href = getCloudflareDashboardHref(accountId, target);
  if (!href) return null;

  const title = target.kind === 'firewall' ? 'Open this Firewall rule in Cloudflare' : target.kind === 'device' ? 'Open Devices in Cloudflare' : undefined;
  return <a href={href} target="_blank" rel="noopener noreferrer" title={title} className="btn-orange inline-flex w-fit justify-center whitespace-nowrap text-sm">
    Manage in Cloudflare <ExternalLink aria-hidden="true" className="size-4" />
  </a>;
}
