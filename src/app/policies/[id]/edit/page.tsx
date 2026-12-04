'use client';
import { toast } from '@/lib/toast';

import { useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import AppLayout from '@/components/layout/AppLayout';
import AccessPolicyForm from '@/components/policies/AccessPolicyForm';
import { getAccessPolicy, getAppsUsingPolicy, updateAccessPolicy } from '@/lib/api';
import type { AccessApp, AccessPolicy } from '@shared/types';

export default function EditReusablePolicyPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const detail = '/policies/' + encodeURIComponent(id);
  const [data, setData] = useState<{ policy: AccessPolicy; apps: AccessApp[] }>();
  const [error, setError] = useState('');
  const [confirmed, setConfirmed] = useState(false);

  useEffect(() => {
    let active = true;
    Promise.all([getAccessPolicy(id), getAppsUsingPolicy(id)]).then(([policy, apps]) => {
      if (!policy.data.success || !policy.data.result || !apps.data.success) throw new Error();
      if (active) setData({ policy: policy.data.result, apps: apps.data.result ?? [] });
    }).catch(() => { if (active) setError('Could not load the policy and its linked applications.'); });
    return () => { active = false; };
  }, [id]);

  const affectsApps = !!data && (data.apps.length > 0 || !!data.policy.app_count);
  return <AppLayout>
    <Link href={detail} className="btn-ghost inline-flex">Back to policy</Link>
    <h1 className="mb-6 mt-4 text-3xl font-bold text-white">Edit Access Policy</h1>
    {error && <p role="alert" className="text-red-300">{error}</p>}
    {!data && !error && <p role="status" className="text-slate-400">Loading policy and applications…</p>}
    {data && <>
      <section className="mb-6 space-y-2 rounded-xl border border-white/10 p-4 text-slate-300">
        <h2 className="font-semibold text-white">Applications using this policy</h2>
        {data.apps.length > 0 && <ul className="list-inside list-disc">{data.apps.map(app => <li key={app.id}>{app.name}</li>)}</ul>}
        {(data.policy.app_count ?? 0) > data.apps.length && <p>Cloudflare reports {data.policy.app_count} total applications using this policy.</p>}
        {!affectsApps && <p>This policy is available to attach to an application.</p>}
        {affectsApps && <label className="flex gap-2">
          <input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />
          Apply these changes to every application using this policy.
        </label>}
      </section>
      <AccessPolicyForm key={data.policy.id} initial={data.policy} submitLabel="Save Policy" submitDisabled={affectsApps && !confirmed}
        onCancel={() => router.push(detail)} onSave={async changes => {
          if (Object.keys(changes).length) {
            const { data: result } = await updateAccessPolicy(id, changes, data.policy.updated_at);
            if (!result.success) throw new Error(result.message || 'Could not update policy.');
          }
          toast.success('Access policy updated.');
          router.push(detail);
        }} />
    </>}
  </AppLayout>;
}
