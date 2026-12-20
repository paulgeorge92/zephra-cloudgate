import { isIP } from 'node:net';
import { domainToASCII } from 'node:url';

export type ServiceApplication = { id: string; publicUrl: string | null; destinationUrl: string };

function hostname(value: string) {
  const raw = value.trim().replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  const normalized = isIP(raw) ? raw : domainToASCII(raw);
  return normalized || null;
}

function urls(value: string | null) {
  if (!value) return [];
  try { const parsed: unknown = JSON.parse(value); if (Array.isArray(parsed)) return parsed.filter((item): item is string => typeof item === 'string'); }
  catch { /* Legacy single URL. */ }
  return [value];
}

function url(value: string) {
  try { return new URL(value.includes('://') ? value : `https://${value}`); }
  catch { return null; }
}

export function serviceMatcher(apps: ServiceApplication[]) {
  const hosts = new Map<string, Set<string>>();
  const origins = new Map<string, Set<string>>();
  const add = (map: Map<string, Set<string>>, key: string, id: string) => {
    const found = map.get(key) ?? new Set<string>(); found.add(id); map.set(key, found);
  };
  for (const app of apps) {
    for (const item of urls(app.publicUrl)) {
      const parsed = url(item);
      const host = parsed && hostname(parsed.hostname);
      if (host) add(hosts, host, app.id);
    }
    const destination = url(app.destinationUrl);
    const origin = destination && hostname(destination.hostname);
    if (origin && destination) {
      if (isIP(origin)) add(origins, `${origin}:${destination.port || (destination.protocol === 'https:' ? '443' : '80')}`, app.id);
      else add(hosts, origin, app.id);
    }
  }
  return (names: (string | null | undefined)[], address?: string | null, port?: number | bigint | null) => {
    const matches = new Set<string>();
    for (const name of names) {
      const host = name && hostname(name);
      if (host) for (const id of hosts.get(host) ?? []) matches.add(id);
    }
    if (address && port !== null && port !== undefined) {
      for (const id of origins.get(`${address}:${port}`) ?? []) matches.add(id);
    }
    return matches.size === 1 ? `app:${[...matches][0]}` : matches.size > 1 ? 'ambiguous:service' : 'unknown:service';
  };
}

/** Mapping observations are valid only for their explicitly verified time interval. */
export type MappingEvidence = {
  applicationId: string; kind: string; normalizedKey: string; validFromMs: bigint;
  verifiedThroughMs: bigint; provenance: string;
};
export type ServiceDecision = { key: string; evidence: string; candidateApplicationId?: string };
export type DestinationEvidence = { names: (string | null | undefined)[]; address?: string | null;
  port?: number | bigint | null; audience?: string | null; route?: string | null; at: bigint; sessionStart?: bigint };

export function exactHost(value: string) {
  const normalized = hostname(value);
  if (!normalized || normalized.includes('*') || normalized.includes('/') || /\s/.test(normalized)) return null;
  if (isIP(normalized)===6) return new URL(`http://[${normalized}]`).hostname.slice(1,-1);
  if (isIP(normalized)) return normalized;
  return normalized.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ? normalized : null;
}

export function endpointKey(value: string) {
  const explicit = /^[a-z][a-z0-9+.-]*:\/\//i.test(value);
  if(!explicit&&isIP(value.trim()))return null;
  const legacyIpv6 = !explicit ? /^([\da-f:.]*:[\da-f:.]*:[\da-f:.]*):(\d+)$/i.exec(value) : null;
  const parsed = url(explicit?value:legacyIpv6&&isIP(legacyIpv6[1])===6?`tcp://[${legacyIpv6[1]}]:${legacyIpv6[2]}`:`tcp://${value}`);
  if (!parsed || parsed.username || parsed.password) return null;
  const name = exactHost(parsed.hostname);
  const port = parsed.port || ({ 'http:': '80', 'https:': '443', 'ssh:': '22', 'rdp:': '3389', 'smb:': '445' } as Record<string,string>)[parsed.protocol];
  return name && port ? `${name}:${port}` : null;
}

export function exactPublicAlias(value: string) {
  const parsed = url(value);
  if (!parsed || parsed.username || parsed.password || parsed.port || (parsed.pathname && parsed.pathname !== '/')) return null;
  return exactHost(parsed.hostname);
}

export function historicalServiceMatcher(mappings: MappingEvidence[], currentApps: ServiceApplication[]) {
  const index = new Map<string, MappingEvidence[]>();
  for (const row of mappings) {
    const key = `${row.kind}:${row.normalizedKey}`;
    const list = index.get(key) ?? [];
    list.push(row); index.set(key, list);
  }
  const current = serviceMatcher(currentApps);
  const valid = (row: MappingEvidence, at: bigint) => row.validFromMs <= at && at < row.verifiedThroughMs;
  return (evidences: DestinationEvidence[]): ServiceDecision => {
    const matches = new Map<string, Set<string>>();
    let currentOnly = false;
    const candidates = new Set<string>();
    for (const item of evidences) {
      const keys: string[] = [];
      const itemMatches = new Map<string, { sources: Set<string>; exact: boolean; host: boolean }>();
      for (const value of item.names) {
        const name = value && exactHost(value);
        if (name) keys.push(`host:${name}`);
        if (name && item.port != null) keys.push(`endpoint:${name}:${item.port}`);
      }
      const address = item.address && exactHost(item.address);
      if (address && item.port != null) keys.push(`endpoint:${address}:${item.port}`);
      if (item.audience) keys.push(`aud:${item.audience}`);
      for (const key of keys) for (const row of index.get(key) ?? []) {
        if (!valid(row, item.at)||(item.sessionStart!==undefined&&row.validFromMs>item.sessionStart)) { currentOnly = true; candidates.add(row.applicationId); continue; }
        const found = itemMatches.get(row.applicationId) ?? { sources: new Set<string>(), exact: false, host: false };
        found.sources.add(row.provenance);
        if (key.startsWith('endpoint:') || key.startsWith('aud:')) found.exact = true;
        else found.host = true;
        itemMatches.set(row.applicationId, found);
      }
      const exactIds = [...itemMatches].filter(([,match])=>match.exact).map(([id])=>id);
      const hostIds = [...itemMatches].filter(([,match])=>match.host).map(([id])=>id);
      // A shared origin hostname cannot identify a port by itself. One verified
      // exact endpoint may resolve that ambiguity, while contradictory unique
      // hostname and endpoint evidence must remain ambiguous.
      const narrowed = exactIds.length===1 && hostIds.length>1 && hostIds.includes(exactIds[0]);
      for (const [id,match] of itemMatches) {
        if (narrowed && id!==exactIds[0]) continue;
        const found = matches.get(id) ?? new Set<string>();
        for (const source of match.sources) found.add(source);
        matches.set(id,found);
      }
      const candidate = current(item.names, item.address, item.port);
      if(candidate.startsWith('app:'))candidates.add(candidate.slice(4));
      currentOnly ||= candidate !== 'unknown:service';
    }
    if (matches.size > 1) return { key: 'ambiguous:service', evidence: 'conflicting-verified-mappings' };
    if (matches.size === 1) {
      const [id, sources] = [...matches][0];
      return { key: `app:${id}`, evidence: sources.has('owner') ? 'owner-verified' : 'provider-verified' };
    }
    if (currentOnly) return { key: 'unknown:service', evidence: 'current-or-outside-verified-interval',
      ...(candidates.size===1?{candidateApplicationId:[...candidates][0]}:{}) };
    const first = evidences[0];
    const route = first?.route?.trim().toUpperCase();
    const complete = first && (index.get('coverage:complete') ?? []).some(row => valid(row, first.at)&&
      (first.sessionStart===undefined||row.validFromMs<=first.sessionStart));
    if (complete && route === 'INTERNET') return { key: 'other:internet', evidence: 'verified-scope-internet-route' };
    if (complete && route && ['MAGIC', 'CFD_TUNNEL', 'WARP', 'MESH'].includes(route)) return { key: 'other:private', evidence: 'verified-scope-private-route' };
    return { key: 'unknown:service', evidence: 'insufficient-evidence' };
  };
}
