import { randomUUID, createHash } from 'node:crypto';
import { BadRequestException, ConflictException } from '@nestjs/common';
import type { PrismaService } from '../prisma.service';
import type { CloudflareService } from '../cloudflare/cloudflare.service';
import { parseStoredList } from '../applications/application-fields';
import { endpointKey, exactHost, exactPublicAlias } from './analytics-service-matching';
import { reportDate } from './analytics-dirty';
import { isIP } from 'node:net';
import { gatewayLogRetentionCutoff } from '../logs/gateway-log-retention';
type ConfiguredApp = {
    id: string;
    name: string;
    publicUrl: string | null;
    destinationUrl: string;
    tunnelId: string | null;
    accessAppId: string | null;
    exposureType: string;
};
type Candidate = {
    applicationId: string;
    kind: string;
    normalizedKey: string;
    historicalName: string | null;
};
export async function readVerifiedMappings(cloudflare: CloudflareService, apps: ConfiguredApp[]) {
    const candidates: Candidate[] = [];
    let complete = true;
    const add = (app: ConfiguredApp, kind: string, key: string) => candidates.push({ applicationId: app.id,
        kind, normalizedKey: key, historicalName: app.name });
    const tunnelIds = [...new Set(apps.flatMap(app => parseStoredList(app.tunnelId)))];
    const tunnels = new Map<string, Awaited<ReturnType<CloudflareService['getTunnelConfig']>>['result']>();
    for (const id of tunnelIds) {
        const response = await cloudflare.getTunnelConfig(id);
        if (!response.success || !response.result || !Array.isArray(response.result.config?.ingress))
            throw new Error('Tunnel mapping inventory incomplete.');
        tunnels.set(id, response.result);
    }
    const access = apps.some(app => app.accessAppId) ? await cloudflare.getAllAccessApps() : [];
    const privateApps = apps.filter(app => app.exposureType === 'WARP');
    const [networks, hostRoutes] = privateApps.length ? await Promise.all([
        cloudflare.getAllPrivateNetworks(), cloudflare.getAllPrivateHostnameRoutes(),
    ]) : [[], []];
    for (const app of apps) {
        const endpoint = endpointKey(app.destinationUrl);
        const originHost = endpoint && exactHost(endpoint.slice(0, endpoint.lastIndexOf(':')));
        const protocol = /^[a-z][a-z0-9+.-]*:\/\//i.exec(app.destinationUrl)?.[0].toLowerCase();
        const ids = parseStoredList(app.tunnelId);
        const aliases = parseStoredList(app.publicUrl);
        const linked = access.filter(row => row.id === app.accessAppId && ['self_hosted', 'ssh', 'rdp', 'vnc', 'infrastructure'].includes(row.type));
        const verifiedAccessAliases = linked.length === 1 ? [linked[0].domain, ...(linked[0].self_hosted_domains ?? []),
            ...(linked[0].destinations ?? []).flatMap(row => row.type === 'public' ? [row.uri] : [])].filter((v): v is string => typeof v === 'string').map(exactPublicAlias) : [];
        let verifiedIngressOrigin = false;
        for (const alias of aliases) {
            const host = exactPublicAlias(alias);
            const matching = ids.flatMap(id => tunnels.get(id)?.config.ingress ?? []).filter(rule => !!rule.hostname && exactPublicAlias(rule.hostname) === host && !rule.path && endpoint !== null && endpointKey(rule.service) === endpoint &&
                (!protocol || rule.service.toLowerCase().startsWith(protocol)));
            if (matching.length === 1) verifiedIngressOrigin = true;
            if (host && (matching.length === 1 || (!ids.length && verifiedAccessAliases.includes(host))))
                add(app, 'host', host);
            else
                complete = false;
        }
        // A verified ingress proves its configured service endpoint at observation time.
        // A hostname origin also supports DNS evidence, where no service port is available.
        if (verifiedIngressOrigin && endpoint) {
            add(app, 'endpoint', endpoint);
            if (originHost && !isIP(originHost)) add(app, 'host', originHost);
        }
        if (app.accessAppId) {
            if (linked.length === 1 && linked[0].aud)
                add(app, 'aud', linked[0].aud);
            else if (!access.some(row => row.id === app.accessAppId && row.type === 'bookmark'))
                complete = false;
        }
        if (app.exposureType === 'WARP' && endpoint) {
            const host = endpoint.slice(0, endpoint.lastIndexOf(':'));
            const ip = isIP(host);
            const normalized = ip ? `${host}/${ip === 4 ? 32 : 128}` : '';
            const routes = ip ? networks.filter(row => !row.deleted_at && row.network === normalized) :
                hostRoutes.filter(row => !row.deleted_at && row.hostname && exactPublicAlias(row.hostname) === host);
            if (routes.length === 1 && ids.includes(routes[0].tunnel_id ?? '')) {
                add(app, 'endpoint', endpoint);
                if (!ip && originHost) add(app, 'host', originHost);
            }
            else
                complete = false;
        }
        else if (app.exposureType === 'WARP' || (app.exposureType !== 'LOCAL' && !aliases.length && !app.accessAppId))
            complete = false;
    }
    if (complete)
        candidates.push({ applicationId: '', kind: 'coverage', normalizedKey: 'complete', historicalName: null });
    return candidates;
}
const candidateKey = (row: Pick<Candidate, 'applicationId' | 'kind' | 'normalizedKey'>) => JSON.stringify([row.applicationId, row.kind, row.normalizedKey]);
/** A failed or incomplete provider read never retires a previous observation. */
export async function publishMappingObservations(prisma: PrismaService, accountId: string, token: string, candidates: Candidate[], checkedAt: bigint, mappingHash: string) {
    await prisma.$transaction(async (tx) => {
        const state = await tx.analyticsState.findUniqueOrThrow({ where: { accountId } });
        if (state.leaseToken !== token || !state.leaseUntilMs || state.leaseUntilMs <= BigInt(Date.now()))
            return;
        const previous = await tx.analyticsApplicationMapping.findMany({ where: { accountId, provenance: 'provider', retiredAtMs: null } });
        const next = new Map(candidates.map(row => [candidateKey(row), row]));
        const existing = new Map(previous.map(row => [candidateKey(row), row]));
        const changedKeys = previous.some(row => !next.has(candidateKey(row))) || candidates.some(row => !existing.has(candidateKey(row)));
        let changedFrom = checkedAt;
        for (const old of previous) {
            const found = next.get(candidateKey(old));
            const missedVerification = checkedAt - old.verifiedThroughMs > 20n * 60000n;
            if (!found || missedVerification || (old.kind === 'coverage' && (state.mappingHash !== mappingHash || changedKeys))) {
                await tx.analyticsApplicationMapping.update({ where: { id: old.id }, data: { retiredAtMs: checkedAt } });
                existing.delete(candidateKey(old));
            }
            else if (checkedAt > old.verifiedThroughMs) {
                // A continuous verified configuration may extend its interval. New/replaced keys start at observation time.
                await tx.analyticsApplicationMapping.update({ where: { id: old.id }, data: {
                        verifiedThroughMs: checkedAt, historicalName: found.historicalName,
                    } });
                if (old.verifiedThroughMs < changedFrom)
                    changedFrom = old.verifiedThroughMs;
            }
        }
        for (const [key, row] of next)
            if (!existing.has(key)) {
                await tx.analyticsApplicationMapping.create({ data: { id: randomUUID(), accountId, ...row,
                        validFromMs: checkedAt, verifiedThroughMs: checkedAt, provenance: 'provider' } });
            }
        // Only existing affected dates with retained events are enqueued; the historical prefix is untouched.
        const from = reportDate(changedFrom);
        const end = reportDate(checkedAt);
        if (changedFrom < checkedAt) {
            const hasEvents = await tx.$queryRaw<{
                present: number;
            }[]> `
        SELECT 1 AS present WHERE EXISTS (SELECT 1 FROM CloudflareDNSLog WHERE sourceAccountId=${accountId} AND eventTimeMs>=${changedFrom} AND eventTimeMs<${checkedAt})
          OR EXISTS (SELECT 1 FROM CloudflareHTTPLog WHERE sourceAccountId=${accountId} AND eventTimeMs>=${changedFrom} AND eventTimeMs<${checkedAt})
          OR EXISTS (SELECT 1 FROM CloudflareNetworkLog WHERE sourceAccountId=${accountId} AND eventTimeMs>=${changedFrom} AND eventTimeMs<${checkedAt})
          OR EXISTS (SELECT 1 FROM CloudflareNetworkSession WHERE sourceAccountId=${accountId} AND sessionEndMs>=${changedFrom} AND sessionEndMs<${checkedAt})
      `;
            if (hasEvents.length)
                await tx.analyticsPartition.updateMany({ where: {
                        accountId, reportDate: { gte: from, lte: end }, publishedRevision: { gt: 0n },
                    }, data: { sourceRevision: { increment: 1 }, status: 'dirty', attempts: 0, nextRetryAt: null } });
        }
        await tx.analyticsState.update({ where: { accountId }, data: { mappingHash } });
    });
}

export type OwnerMappingReview = { applicationId: string; kind: string; normalizedKey: string; from: string; to: string; confirmation?: string };

/** Preview an explicitly attested interval; only a second request with the exact preview hash can persist it. */
export async function reviewOwnerMapping(prisma: PrismaService, accountId: string, input: OwnerMappingReview) {
    const timestamp = (value: string) => {
        if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) || !Number.isFinite(Date.parse(value))) throw new BadRequestException('Choose exact historical timestamps with timezone.');
        return BigInt(Date.parse(value));
    };
    if (!input || typeof input.applicationId !== 'string' || !input.applicationId || input.applicationId.length > 128 ||
        typeof input.normalizedKey !== 'string' || !input.normalizedKey || input.normalizedKey.length > 512 || !['host', 'endpoint', 'aud'].includes(input.kind)) {
        throw new BadRequestException('Choose an existing application and exact candidate mapping.');
    }
    const from = timestamp(input.from), to = timestamp(input.to);
    if (from < gatewayLogRetentionCutoff() || to <= from || to > BigInt(Date.now())) throw new BadRequestException('Choose an interval entirely within retained historical time.');
    const first = reportDate(from), last = reportDate(to - 1n);
    return prisma.$transaction(async tx => {
        const app = await tx.application.findUnique({where:{id:input.applicationId}});
        const verified = await tx.analyticsApplicationMapping.findFirst({where:{accountId,applicationId:input.applicationId,kind:input.kind,normalizedKey:input.normalizedKey,provenance:'provider'}});
        const appEndpoint = app && endpointKey(app.destinationUrl);
        const originHost = appEndpoint && exactHost(appEndpoint.slice(0, appEndpoint.lastIndexOf(':')));
        const currentCandidate = app && (input.kind==='host' ? parseStoredList(app.publicUrl).map(exactPublicAlias).includes(input.normalizedKey) || originHost===input.normalizedKey : input.kind==='endpoint' ? appEndpoint===input.normalizedKey : false);
        if (!currentCandidate && !verified) throw new BadRequestException('This mapping is not a current configuration candidate or previously verified provider mapping.');
        const conflicts = await tx.analyticsApplicationMapping.count({where:{accountId,kind:input.kind,normalizedKey:input.normalizedKey,applicationId:{not:input.applicationId},validFromMs:{lt:to},verifiedThroughMs:{gt:from}}});
        if(conflicts)throw new ConflictException('A different application has verified ownership of this destination during the chosen interval.');
        const affected = await tx.analyticsPartition.count({where:{accountId,reportDate:{gte:first,lte:last}}});
        const confirmation = createHash('sha256').update(JSON.stringify([accountId,input.applicationId,input.kind,input.normalizedKey,String(from),String(to),app?.publicUrl,app?.destinationUrl,verified?.id])).digest('hex');
        const id='owner:'+confirmation;
        const existing=await tx.analyticsApplicationMapping.findUnique({where:{id}});
        const preview={applicationId:input.applicationId,applicationName:app?.name??verified?.historicalName??input.applicationId,kind:input.kind,normalizedKey:input.normalizedKey,from:new Date(Number(from)).toISOString(),to:new Date(Number(to)).toISOString(),affectedPartitions:affected,confirmation,recorded:!!existing};
        if(input.confirmation===undefined||existing)return preview;
        if(input.confirmation!==confirmation)throw new ConflictException('The candidate mapping changed. Review it again before confirming.');
        await tx.analyticsApplicationMapping.create({data:{id,accountId,applicationId:input.applicationId,kind:input.kind,normalizedKey:input.normalizedKey,validFromMs:from,verifiedThroughMs:to,retiredAtMs:to,provenance:'owner',historicalName:preview.applicationName}});
        await tx.analyticsPartition.updateMany({where:{accountId,reportDate:{gte:first,lte:last}},data:{sourceRevision:{increment:1},status:'dirty',attempts:0,nextRetryAt:null}});
        return {...preview,recorded:true};
    },{timeout:10000});
}
