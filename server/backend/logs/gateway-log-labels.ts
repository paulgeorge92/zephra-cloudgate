import type { CloudflareService } from '../cloudflare/cloudflare.service';
import type { CloudflareDevice } from '../cloudflare/cloudflare.types';
import type { GatewayLogLabels } from '../shared/types';
import { gatewayLogPolicyId } from '../shared/gateway-log-policy-id';
import { cloudflareGlobalPolicyIds, cloudflareGlobalPolicyLabels } from './cloudflare-global-policies';

const maxDevicePages = 40;

export async function readGatewayLogLabels(cloudflare: CloudflareService, accountId: string,
  fallback?: GatewayLogLabels): Promise<GatewayLogLabels> {
  const client = await cloudflare.createGatewayLogLabelReader(accountId).catch(() => undefined);
  if (!client) return fallback ?? { policies: cloudflareGlobalPolicyLabels, devices: [] };
  const [policies, devices] = await Promise.allSettled([
    client.rules().then(response => {
      if (!response.success || !Array.isArray(response.result)) throw new Error('Cloudflare policy labels are unavailable.');
      return response.result;
    }),
    fetchDevices(client, fallback?.devices ?? []),
  ]);
  return {
    policies: [
      ...(policies.status === 'fulfilled'
        ? resourceNames(policies.value, gatewayLogPolicyId).filter(({ id }) => !cloudflareGlobalPolicyIds.has(id))
        : fallback?.policies.filter(({ id }) => !cloudflareGlobalPolicyIds.has(id)) ?? []),
      ...cloudflareGlobalPolicyLabels,
    ],
    devices: devices.status === 'fulfilled' ? resourceNames(devices.value) : fallback?.devices ?? [],
  };
}

type LabelReader = Awaited<ReturnType<CloudflareService['createGatewayLogLabelReader']>>;

async function fetchDevices(client: LabelReader, fallback: GatewayLogLabels['devices']) {
  const devices: CloudflareDevice[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < maxDevicePages; page += 1) {
    const response = await client.devices(cursor).catch(() => undefined);
    if (!response?.success || !Array.isArray(response.result)) return devices.length ? devices : fallback;
    devices.push(...response.result);
    cursor = response.result_info?.cursor;
    if (!cursor || seen.has(cursor)) break;
    seen.add(cursor);
  }
  return devices;
}

function resourceNames(records: { id?: string; name?: string }[], normalizeId = (id: string) => id.trim().toLowerCase()) {
  const names = new Map<string, string>();
  for (const { id, name } of records) {
    if (typeof id === 'string' && id.trim() && typeof name === 'string' && name.trim()) names.set(normalizeId(id), name.trim());
  }
  return Array.from(names, ([id, name]) => ({ id, name }));
}
