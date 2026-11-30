import type { Application } from '@prisma/client';
import type { CloudflareAccessApplication, CloudflareDNSRecord, CloudflareIngressRule } from './cloudflare.types';
import { ApplicationExposureTypeEnum as Exposure } from '../shared/types';
import { parseStoredList } from '../applications/application-fields';

type AccessApp = CloudflareAccessApplication & { id: string };
type TunnelRoute = { hostname: string; origin: string; tunnelId: string; dnsId: string };
type AppProjection = Pick<Application, 'name' | 'accessAppId' | 'logoUrl' | 'destinationUrl' | 'destinationType' | 'exposureType'> & {
  publicUrls: string[];
  routes: TunnelRoute[];
};

function tunnelDns(record: CloudflareDNSRecord) {
  const hostname = rootHostname(record.name);
  const target = record.content?.trim().toLowerCase().match(/^([\w-]+)\.(?:fed-)?cfargotunnel\.com\.?$/);
  if (record.type === 'CNAME' && hostname && target) return { hostname, tunnelId: target[1] };
}

export function findPublishedTunnelHostnames(dns: CloudflareDNSRecord[], ingressByTunnel: ReadonlyMap<string, CloudflareIngressRule[]>) {
  return new Set(dns.flatMap(record => {
    const target = tunnelDns(record);
    if (!target) return [];
    const ingress = ingressByTunnel.get(target.tunnelId);
    return ingress?.some(rule => rule.service && !rule.service.startsWith('http_status:') &&
      rule.hostname && rootHostname(rule.hostname) === target.hostname) ? [target.hostname] : [];
  }));
}

export function findTunnelRoutes(dns: CloudflareDNSRecord[], ingressByTunnel: ReadonlyMap<string, CloudflareIngressRule[]>) {
  const routes = new Map<string, TunnelRoute>();
  const ambiguousHosts = new Set<string>();
  for (const record of dns) {
    const target = tunnelDns(record);
    if (!target) continue;
    const { hostname, tunnelId } = target;
    const ingress = ingressByTunnel.get(tunnelId);
    if (!ingress) continue;
    const matches = ingress.filter(rule => rule.hostname && rootHostname(rule.hostname) === hostname);
    if (matches.length !== 1 || matches[0].path || !matches[0].service) continue;
    const origin = matches[0].service.trim();
    if (!/^(?:[a-z][a-z0-9+.-]*:\/\/|unix(?:\+tls)?:\/)/i.test(origin)) continue;
    // Ingress is ordered. A catch-all or a matching wildcard above the exact rule may take precedence.
    const earlierRules = ingress.slice(0, ingress.indexOf(matches[0]));
    if (earlierRules.some(rule => !rule.hostname || (rule.hostname.startsWith('*.') && hostname.endsWith(rule.hostname.slice(1).toLowerCase())))) continue;
    if (routes.has(hostname)) ambiguousHosts.add(hostname);
    routes.set(hostname, { hostname, origin, tunnelId, dnsId: record.id });
  }
  return [...routes.values()].filter(route => !ambiguousHosts.has(route.hostname));
}

export function projectApplications(accessApps: AccessApp[], routes: TunnelRoute[], reservedAccessIds: ReadonlySet<string>, unpublished: ReadonlySet<string>) {
  const projected: AppProjection[] = [];
  const byHostname = new Map(routes.map(route => [route.hostname, route]));
  const assignedHosts = new Set<string>();
  const accessByOrigin = new Map<string, Set<AppProjection>>();
  const wildcardScopes: string[] = [];

  for (const app of accessApps) {
    const destinations = app.destinations ?? [];
    const listedUrls = unique((destinations.length
      ? destinations.flatMap(dest => dest.type === 'public' ? [dest.uri] : [])
      : [...(app.self_hosted_domains ?? []), app.domain]).flatMap(value => {
      const url = webUrl(value);
      return url ? [url.href.replace(/\/$/, '')] : [];
    }));
    const publicUrls = listedUrls.filter(value => {
      const hostname = webUrl(value)?.hostname.replace(/\.$/, '');
      return !hostname || !unpublished.has(hostname);
    });
    if (listedUrls.length && !publicUrls.length) continue;
    const privateDestination = destinations.find(dest => dest.type === 'private');
    const hosts = unique(publicUrls.flatMap(url => rootHostname(url) ?? []));
    const appRoutes = hosts.flatMap(host => byHostname.get(host) ?? []);
    for (const host of hosts) assignedHosts.add(host);
    if (app.type === 'self_hosted') {
      for (const address of publicUrls) {
        const host = webUrl(address)?.hostname;
        if (host?.startsWith('*.')) wildcardScopes.push(host.slice(1));
      }
    }
    if (reservedAccessIds.has(app.id)) continue;
    const origins = unique(appRoutes.map(route => route.origin));
    const isPrivate = publicUrls.length === 0 && !!privateDestination;
    const privateHost = privateDestination?.cidr?.split('/')[0] || privateDestination?.hostname || '';
    const origin = isPrivate ? [privateHost, privateDestination.port_range].filter(Boolean).join(':') : origins.length === 1 ? origins[0] : '';
    const projection: AppProjection = {
      name: app.name?.trim() || origin, accessAppId: app.id, logoUrl: app.logo_url ?? null, publicUrls,
      routes: appRoutes, destinationUrl: origin, destinationType: isPrivate ? 'CIDR' : 'URI',
      exposureType: isPrivate ? Exposure.WARP : app.type !== 'bookmark' && app.policies?.length ? Exposure.PUBLIC_WITH_ACCESS : Exposure.PUBLIC,
    };
    projected.push(projection);
    // Count a multi-origin Access app as a claim on each origin, but attach aliases only to single-origin apps.
    for (const service of origins) {
      const access = accessByOrigin.get(service) ?? new Set();
      access.add(projection);
      accessByOrigin.set(service, access);
    }
  }

  const byOrigin = new Map<string, AppProjection>();
  for (const route of routes) {
    if (assignedHosts.has(route.hostname) || wildcardScopes.some(scope => route.hostname.endsWith(scope))) continue;
    const access = accessByOrigin.get(route.origin);
    const matchingApp = access?.size === 1 ? [...access][0] : undefined;
    let projection = matchingApp?.destinationUrl === route.origin ? matchingApp : byOrigin.get(route.origin);
    if (!projection) {
      projection = {
        name: route.origin, accessAppId: null, logoUrl: null, publicUrls: [], routes: [],
        destinationType: 'URI', destinationUrl: route.origin, exposureType: Exposure.PUBLIC,
      };
      byOrigin.set(route.origin, projection);
      projected.push(projection);
    }
    projection.publicUrls.push(`https://${route.hostname}`);
    projection.routes.push(route);
    // A group with a public alias still has a public entry point.
    projection.exposureType = Exposure.PUBLIC;
  }
  return projected;
}

export function reconcileApplications(projected: AppProjection[], existing: Application[], remoteAccessIds: ReadonlySet<string>) {
  const byAccess = new Map(existing.map(row => [row.accessAppId, row]));
  const projectedAccessIds = new Set(projected.map(app => app.accessAppId));
  const available = existing.filter(row => row.exposureType !== Exposure.LOCAL &&
    (!row.accessAppId || !projectedAccessIds.has(row.accessAppId)));
  const byHost = new Map<string, Set<AppProjection>>();
  for (const app of projected) {
    for (const route of app.routes) {
      const matches = byHost.get(route.hostname) ?? new Set();
      matches.add(app);
      byHost.set(route.hostname, matches);
    }
  }
  const candidates = new Map<AppProjection, { row: Application; allHostsMatched: boolean }[]>();
  for (const row of available) {
    const hosts = parseStoredList(row.publicUrl).map(rootHostname);
    const matches = hosts.map(host => host ? byHost.get(host) : undefined);
    const unambiguous = unique(matches.flatMap(match => match?.size === 1 ? [...match] : []));
    const app = unambiguous.find(match => match.destinationUrl === row.destinationUrl) ?? unambiguous[0];
    if (!app) continue;
    const rows = candidates.get(app) ?? [];
    rows.push({ row, allHostsMatched: matches.every(match => match?.size === 1) });
    candidates.set(app, rows);
  }
  const kept = new Set<string>();
  const removed = new Set<string>();
  const writes = projected.map(app => {
    const linked = app.accessAppId ? byAccess.get(app.accessAppId) : undefined;
    const matches = candidates.get(app) ?? [];
    const current = linked ?? matches.find(match => !parseStoredList(match.row.sharedPublicHostnames).length)?.row ?? matches[0]?.row;
    if (current) kept.add(current.id);
    const mergeable = matches.filter(match => match.allHostsMatched && !match.row.accessAppId &&
      !parseStoredList(match.row.sharedPublicHostnames).length).map(match => match.row);
    const localName = current?.nameManagedLocally ? current : mergeable.find(row => row.nameManagedLocally);
    const localLogo = current?.logoManagedLocally ? current : mergeable.find(row => row.logoManagedLocally);
    const name = localName?.name ?? app.name;
    const logoUrl = localLogo ? localLogo.logoUrl : app.logoUrl;
    for (const { row, allHostsMatched } of matches) {
      if (row.id !== current?.id && !row.accessAppId && allHostsMatched && !parseStoredList(row.sharedPublicHostnames).length &&
          (!row.nameManagedLocally || row.name === name) && (!row.logoManagedLocally || row.logoUrl === logoUrl)) {
        removed.add(row.id);
      }
    }
    const { publicUrls, routes, ...metadata } = app;
    const configuredWarp = current?.exposureType === Exposure.WARP && metadata.exposureType === Exposure.WARP &&
      parseStoredList(current.tunnelId).length > 0;
    const destinationUrl = current && (configuredWarp || !metadata.destinationUrl && !routes.length) ? current.destinationUrl : metadata.destinationUrl;
    return { id: current?.id, data: {
      ...metadata,
      name,
      logoUrl,
      nameManagedLocally: !!localName,
      logoManagedLocally: !!localLogo,
      destinationUrl,
      destinationType: current?.destinationUrl === destinationUrl ? current.destinationType : metadata.destinationType,
      publicUrl: JSON.stringify(unique(publicUrls).sort()),
      tunnelId: configuredWarp ? current.tunnelId : JSON.stringify(unique(routes.map(route => route.tunnelId)).sort()),
      dnsRecordId: JSON.stringify(unique(routes.map(route => route.dnsId)).sort()),
    } };
  });
  for (const row of available) {
    if (row.accessAppId && !remoteAccessIds.has(row.accessAppId) && !kept.has(row.id)) removed.add(row.id);
  }
  return { writes, removed: [...removed] };
}

function webUrl(value?: string) {
  if (!value?.trim()) return undefined;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `https://${value.trim()}`);
    if ((url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password) return url;
  } catch { /* Ignore invalid provider destinations. */ }
}

function rootHostname(value: string) {
  const url = webUrl(value);
  if (url && url.pathname === '/' && !url.search && !url.hash && !url.port && !url.hostname.includes('*') && url.hostname.includes('.')) {
    return url.hostname.replace(/\.$/, '');
  }
}

function unique<T>(values: T[]) {
  return [...new Set(values)];
}
