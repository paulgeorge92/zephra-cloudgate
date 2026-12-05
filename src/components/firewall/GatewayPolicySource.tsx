'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import AppLayout from '@/components/layout/AppLayout';
import { getFirewallPolicy } from '@/lib/api';
import type { FirewallPolicy } from '@shared/types';
import GatewayPolicyEditor from './GatewayPolicyEditor';
import { canManageGatewayPolicy } from './GatewayRuleActions';

export default function GatewayPolicySource({ id, mode }: { id: string; mode: 'edit' | 'clone' }) {
  const [record, setRecord] = useState<{ id: string; rule?: FirewallPolicy; error?: string }>();
  useEffect(() => {
    let active = true;
    getFirewallPolicy(id).then(({ data }) => {
      if (!data.success || data.result?.id !== id) throw new Error(data.message || 'CloudGate could not load the Gateway rule.');
      if (!canManageGatewayPolicy(data.result)) throw new Error('CloudGate can manage DNS, Network, and HTTP Gateway rules.');
      if (active) setRecord({ id, rule: data.result });
    }).catch(error => {
      if (active) setRecord({ id, error: error instanceof Error ? error.message : 'CloudGate could not load the Gateway rule.' });
    });
    return () => { active = false; };
  }, [id]);

  const current = record?.id === id ? record : undefined;
  if (current?.rule) return <GatewayPolicyEditor key={mode + id} source={current.rule} mode={mode} />;
  return <AppLayout>
    <div className="glass-panel space-y-4 p-8">
      <p role={current?.error ? 'alert' : 'status'}>{current?.error || 'Loading Gateway rule…'}</p>
      <Link className="btn-ghost inline-flex" href={'/firewall/' + encodeURIComponent(id)}>Back to Gateway rule</Link>
    </div>
  </AppLayout>;
}
