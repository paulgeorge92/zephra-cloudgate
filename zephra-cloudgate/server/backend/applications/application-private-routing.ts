import { BadGatewayException, BadRequestException, ConflictException } from '@nestjs/common';
import { isIP } from 'node:net';
import type { CloudflareService } from '../cloudflare/cloudflare.service';
import type { CloudflareAppPrivateDestination } from '../cloudflare/cloudflare.types';
import { validateLocalDestination } from './application-fields';

import type { ManagedApplicationResource } from './application-resources';

const defaultPorts: Record<string, string> = {
  'http:': '80', 'https:': '443', 'ws:': '80', 'wss:': '443', 'ssh:': '22', 'rdp:': '3389', 'smb:': '445', 'ftp:': '21',
};

export function warpOrigin(value: string, legacy = false) {
  if (legacy && !value.includes('://')) {
    const match = /^(.+):(\d+)$/.exec(value.trim());
    if (match) {
      const [, address, port] = match;
      value = `tcp://${isIP(address) === 6 ? `[${address}]` : address}:${port}`;
    }
  }
  validateLocalDestination(value, 'URI');
  const url = new URL(value);
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  const version = isIP(host);
  const port = url.port || defaultPorts[url.protocol];
  if (!host || host === 'localhost' || host.endsWith('.localhost') ||
    /^(?:127\.|0\.0\.0\.0$)/.test(host) || host === '::1' || host === '::' ||
    (!version && (host.length > 253 || !host.split('.').every(part => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part))))) {
    throw new BadRequestException('Enter a routable IP address or a private hostname for the WARP origin.');
  }
  if (!port || Number(port) < 1 || Number(port) > 65535) {
    throw new BadRequestException('Enter a valid port for the WARP origin.');
  }
  return { host, port, cidr: version ? `${host}/${version === 4 ? 32 : 128}` : undefined, udp: url.protocol === 'udp:' };
}

type WarpOrigin = ReturnType<typeof warpOrigin>;

export async function verifyWarpTunnel(cloudflare: CloudflareService, tunnelId: string) {
  if (!tunnelId) throw new BadRequestException('Select a Cloudflare tunnel for the WARP route.');
  const tunnel = await cloudflare.getTunnel(tunnelId).catch(() => {
    throw new BadGatewayException('CloudGate could not verify the selected WARP tunnel.');
  });
  if (!tunnel.success || tunnel.result?.id !== tunnelId || tunnel.result.deleted_at) {
    throw new BadRequestException('Select an active Cloudflare tunnel for the WARP route.');
  }
}

export async function findWarpRoute(cloudflare: CloudflareService, target: WarpOrigin, tunnelId: string) {
  const route = await (target.cidr ? cloudflare.getPrivateNetworkByIp(target.host) : findHostnameRoute(cloudflare, target.host))
    .catch(error => {
      if (error instanceof ConflictException) throw error;
      throw new BadGatewayException('CloudGate could not read the existing WARP routes from Cloudflare.');
    });
  if (!route || route.deleted_at) return null;
  if (!route.id || !route.tunnel_id) throw new BadGatewayException('Cloudflare returned an incomplete WARP route.');
  if (route.tunnel_id !== tunnelId) {
    throw new ConflictException(`The effective WARP route for ${target.host} uses another tunnel. Select that tunnel or update routing in Cloudflare.`);
  }
  return route;
}

async function findHostnameRoute(cloudflare: CloudflareService, host: string) {
  const routes = await cloudflare.getAllPrivateHostnameRoutes();
  const matching = routes.filter(route => {
    const name = route.hostname?.toLowerCase().replace(/\.$/, '');
    return !route.deleted_at && name && (name === host || (name.startsWith('*.') && host.endsWith(name.slice(1))));
  }).sort((a, b) => routeSpecificity(b.hostname!) - routeSpecificity(a.hostname!));
  if (matching.length > 1 && routeSpecificity(matching[0].hostname!) === routeSpecificity(matching[1].hostname!)) {
    throw new ConflictException('Cloudflare returned overlapping private hostname routes. Review them before publishing.');
  }
  return matching[0] ?? null;
}

function routeSpecificity(hostname: string) {
  return hostname.startsWith('*.') ? hostname.length : Number.MAX_SAFE_INTEGER;
}

export async function provisionWarpRoute(cloudflare: CloudflareService, target: WarpOrigin, tunnelId: string, undo: (() => Promise<unknown>)[]): Promise<ManagedApplicationResource | undefined> {
  if (await findWarpRoute(cloudflare, target, tunnelId)) return;
  const { cidr, host } = target;
  const response = await (cidr ? cloudflare.createPrivateNetwork(cidr, tunnelId) : cloudflare.createPrivateHostnameRoute(host, tunnelId))
    .catch(() => null);
  const route = response?.result;
  if (!response?.success || !route?.id) {
    // A failed response can still leave a live route. Keep Access if its absence cannot be confirmed.
    const effective = await findWarpRoute(cloudflare, target, tunnelId).catch(() => undefined);
    if (effective !== null) undo.push(async () => { throw new Error('The outcome of the WARP route write is unknown.'); });
    throw new BadGatewayException('Cloudflare did not confirm creation of the WARP route. Check the route before retrying.');
  }
  undo.push(async () => {
    const removed = await (cidr ? cloudflare.deletePrivateNetwork(route.id) : cloudflare.deletePrivateHostnameRoute(route.id));
    if (!removed.success) throw new Error('Cloudflare rejected WARP route rollback.');
  });
  const exact = cidr ? 'network' in route && canonicalCidr(route.network) === cidr :
    'hostname' in route && route.hostname?.toLowerCase().replace(/\.$/, '') === host;
  if (!exact || route.tunnel_id !== tunnelId || (await findWarpRoute(cloudflare, target, tunnelId))?.id !== route.id) {
    throw new BadGatewayException('Cloudflare did not confirm that the new WARP route reaches the selected tunnel.');
  }
  return { kind: cidr ? 'ip' : 'hostname', id: route.id, target: cidr ?? host, tunnelId };
}

export async function warpAccessDestination(cloudflare: CloudflareService, target: WarpOrigin): Promise<CloudflareAppPrivateDestination> {
  const settings = { type: 'private' as const, port_range: target.port, ...(target.udp && { l4_protocol: 'udp' as const }) };
  if (!target.cidr) return { ...settings, hostname: target.host };
  const vnet_id = await cloudflare.getDefaultPrivateNetworkId().catch(() => {
    throw new BadGatewayException('CloudGate could not verify the default WARP virtual network.');
  });
  return { ...settings, cidr: target.cidr, vnet_id };
}

export function matchesWarpDestination(actual: CloudflareAppPrivateDestination, expected: CloudflareAppPrivateDestination, allowAllNetworks = true) {
  const sameAddress = expected.hostname
    ? actual.hostname?.toLowerCase().replace(/\.$/, '') === expected.hostname && !actual.cidr
    : canonicalCidr(actual.cidr) === expected.cidr && (actual.vnet_id === expected.vnet_id || (allowAllNetworks && !actual.vnet_id));
  const port = actual.port_range || actual.port;
  return sameAddress && (port === expected.port_range || port === `${expected.port_range}-${expected.port_range}`) &&
    (expected.l4_protocol === 'udp' ? actual.l4_protocol === 'udp' : actual.l4_protocol !== 'udp');
}

function canonicalCidr(value?: string) {
  const [ip, prefix] = value?.split('/') ?? [];
  if (ip && isIP(ip) === 6 && prefix === '128') {
    return new URL(`http://[${ip}]`).hostname.slice(1, -1) + '/128';
  }
  return value;
}
