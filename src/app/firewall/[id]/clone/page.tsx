import GatewayPolicySource from '@/components/firewall/GatewayPolicySource';

export default async function CloneFirewallPolicyPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <GatewayPolicySource id={id} mode="clone" />;
}
