import type { CloudflareService } from '../cloudflare/cloudflare.service';
import type { CloudflareDevice } from '../cloudflare/cloudflare.types';
import type { GatewayLogLabels } from '../shared/types';

const maxDevicePages = 40;

export async function readGatewayLogLabels(cloudflare: CloudflareService, accountId: string): Promise<GatewayLogLabels> {
  const client = await cloudflare.createGatewayLogLabelReader(accountId);
  const [policies, devices] = await Promise.allSettled([
    client.rules().then(response => response.success && Array.isArray(response.result) ? response.result : []),
    fetchDevices(client),
  ]);
  return {
    policies: policies.status === 'fulfilled' ? resourceNames(policies.value) : [],
    devices: devices.status === 'fulfilled' ? resourceNames(devices.value) : [],
  };
}

type LabelReader = Awaited<ReturnType<CloudflareService['createGatewayLogLabelReader']>>;

async function fetchDevices(client: LabelReader) {
  const devices: CloudflareDevice[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < maxDevicePages; page += 1) {
    const response = await client.devices(cursor).catch(() => undefined);
    if (!response?.success || !Array.isArray(response.result)) break;
    devices.push(...response.result);
    cursor = response.result_info?.cursor;
    if (!cursor || seen.has(cursor)) break;
    seen.add(cursor);
  }
  return devices;
}

function resourceNames(records: { id?: string; name?: string }[]) {
  const names = new Map<string, string>();
  for (const { id, name } of records) {
    if (typeof id === 'string' && typeof name === 'string' && name.trim()) names.set(id.toLowerCase(), name.trim());
  }
  return Array.from(names, ([id, name]) => ({ id, name }));
}
