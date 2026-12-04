'use client';

import { useRouter } from 'next/navigation';
import { toast } from '@/lib/toast';
import AppLayout from '@/components/layout/AppLayout';
import AccessPolicyForm from '@/components/policies/AccessPolicyForm';
import { createAccessPolicy } from '@/lib/api';
import { ChevronLeft, Shield } from 'lucide-react';
import Link from 'next/link';

export default function CreatePolicyPage() {
  const router = useRouter();
  return <AppLayout>
    <div className="mb-8 border-b border-white/5 pb-8">
      <Link href="/policies" className="mb-6 flex items-center gap-2 text-xs font-bold uppercase tracking-widest text-slate-400 hover:text-white">
        <ChevronLeft className="h-4 w-4" /> Back to Policies
      </Link>
      <div className="flex items-center gap-5">
        <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-orange-500/20 bg-orange-500/10">
          <Shield className="h-7 w-7 text-orange-500" />
        </div>
        <h1 className="text-4xl font-extrabold tracking-tight text-white">Create Access Policy</h1>
      </div>
    </div>
    <AccessPolicyForm submitLabel="Create Policy" onCancel={() => router.push('/policies')} onSave={async policy => {
      const { data } = await createAccessPolicy(policy);
      if (data.success === false || data.result?.success === false) throw new Error(data.message || 'Cloudflare could not create the policy.');
      const id = data.result?.result?.id || data.result?.id;
      toast.success('Access policy created.');
      router.push(id ? '/policies/' + id : '/policies');
    }} />
  </AppLayout>;
}
