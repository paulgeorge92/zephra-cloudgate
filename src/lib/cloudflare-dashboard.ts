export type CloudflareDashboardTarget = { kind: 'firewall' | 'tunnel' | 'list' | 'device' | 'policy' | 'bucket'; id: string };

export function getCloudflareDashboardHref(accountId: string | undefined, target: CloudflareDashboardTarget) {
  const account = accountId?.trim();
  if (!account || !/^[a-f0-9]{32}$/i.test(account)) return undefined;
  const host = `https://dash.cloudflare.com/${account}`;
  const one = `${host}/one`;
  const id = target.id?.trim();
  if (!id || id === '.' || id === '..') return undefined;
  const resource = encodeURIComponent(id);
  switch (target.kind) {
    case 'device':
      return `${one}/team-resources/devices/${resource}`;
    case 'firewall':
      return `${one}/traffic-policies/policies/${resource}/details`;
    case 'list':
      return `${one}/reusable-components/lists/${resource}`;
    case 'policy':
      return `${one}/access-controls/policies/${resource}`;
    case 'bucket':
      return `${host}/r2/default/buckets/${resource}`;
    case 'tunnel':
      return `${host}/tunnels/${resource}/overview`;
  }
}
