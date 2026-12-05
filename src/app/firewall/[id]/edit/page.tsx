import GatewayPolicySource from '@/components/firewall/GatewayPolicySource';

export default async function EditFirewallPolicyPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <GatewayPolicySource id={id} mode="edit" />;
}
