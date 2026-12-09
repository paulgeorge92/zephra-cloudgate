import { lookup } from 'node:dns';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { logServerError } from '../shared/server-logging';

export type ServiceHealth = 'healthy' | 'failed' | 'unknown';

const blocked = new BlockList();
blocked.addSubnet('0.0.0.0', 8);
blocked.addSubnet('169.254.0.0', 16);
blocked.addSubnet('224.0.0.0', 3);
blocked.addAddress('100.100.100.200');
blocked.addAddress('168.63.129.16');
blocked.addAddress('::', 'ipv6');
blocked.addSubnet('fe80::', 10, 'ipv6');
blocked.addSubnet('ff00::', 8, 'ipv6');
blocked.addAddress('fd00:ec2::254', 'ipv6');

function allowed(address: string) {
  const family = isIP(address);
  return family !== 0 && !blocked.check(address, family === 4 ? 'ipv4' : 'ipv6');
}

class BlockedOrigin extends Error {}

const lookupOrigin: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, '');
    const candidates = addresses.filter(({ address }) => allowed(address));
    if (!candidates.length) return callback(new BlockedOrigin(), '');
    if (options.all) callback(null, candidates);
    else callback(null, candidates[0].address, candidates[0].family);
  });
};

export function monitoredOrigin(destinationUrl: string) {
  try {
    const url = new URL(destinationUrl);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
    const hostname = url.hostname.replace(/^\[|\]$/g, '');
    if (!hostname || (isIP(hostname) && !allowed(hostname))) return null;
    return url;
  } catch {
    return null;
  }
}

export function checkOrigin(url: URL): Promise<ServiceHealth> {
  const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
  return new Promise(resolve => {
    const request = send(url, {
      method: 'HEAD', agent: false, signal: AbortSignal.timeout(5_000), lookup: lookupOrigin,
    }, response => {
      const status = response.statusCode ?? 0;
      response.destroy();
      if (status >= 500) logServerError('ServiceHealth.checkOrigin', { message: `Application origin returned HTTP ${status}.` }, { providerStatus: status });
      // A redirect, login challenge, or missing HEAD endpoint still establishes origin reachability.
      resolve(status >= 500 ? 'failed' : status >= 200 ? 'healthy' : 'unknown');
    });
    request.once('error', error => {
      if (!(error instanceof BlockedOrigin)) logServerError('ServiceHealth.checkOrigin', error, { stage: 'probe origin' });
      resolve(error instanceof BlockedOrigin ? 'unknown' : 'failed');
    });
    request.end();
  });
}

export function tunnelSample(status: string | undefined): ServiceHealth {
  if (status === 'healthy') return 'healthy';
  if (status === 'down') return 'failed';
  return 'unknown';
}

type SampleState = { lastSlot: number; streak: number; down: boolean };

export function nextServiceSample(previous: SampleState | null, observed: ServiceHealth, slot: number) {
  const down = previous?.down ?? false;
  const consecutive = previous?.lastSlot === slot - 1 ? previous.streak : 0;
  const streak = (down ? observed === 'healthy' : observed === 'failed') ? consecutive + 1 : 0;
  if (streak >= (down ? 2 : 3)) return { lastSlot: slot, streak: 0, down: !down };
  return { lastSlot: slot, streak, down };
}
