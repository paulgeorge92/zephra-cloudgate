import { BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import type { PrismaService } from '../prisma.service';
import { reportBounds, reportDate } from './analytics-dirty';
import { logWindowCoverage } from '../logs/log-explorer-coverage';
import { gatewayLogRetentionCutoff } from '../logs/gateway-log-retention';
import { cloudflareGlobalPolicyIds } from '../logs/cloudflare-global-policies';
import type { AnalyticsReadinessQuery, AnalyticsReadScope, AnalyticsOverviewResult, AnalyticsRankingResult } from '../shared/types';
const sources = ['dns', 'network', 'http', 'sessions'] as const;
const dayMs = 86400000n;
const dimensions = ['user', 'device', 'service', 'serviceEvidence', 'route', 'internetApplication', 'attributedApplication', 'application', 'category', 'matchedCategory', 'host', 'domain', 'policy', 'destination', 'closeReason', 'tcpCloseOutcome', 'threatEvidence', 'rcode', 'httpStatus', 'port', 'protocol', 'transport', 'tunnel', 'replica', 'egressRule', 'tlsCertificateResult', 'onramp', 'country', 'internet:application', 'internet:host', 'internet:domain', 'internet:category'] as const;
const actions = ['Allow', 'Block', 'Bypass', 'Override', 'Safe Search', 'Authenticate', 'Audit SSH', 'Do not inspect', 'Isolate', 'Other', 'Unknown', 'Completed'];
export type ReadinessQuery = AnalyticsReadinessQuery;
export type AnalyticsLabels = {
    devices?: {
        id: string;
        name: string;
    }[];
    policies?: {
        id: string;
        name: string;
    }[];
    applications?: {
        id: number;
        name: string;
    }[];
    categories?: {
        id: number;
        name: string;
    }[];
};
type Row = {
    key: string;
    dataset: string;
    action: string;
    events: bigint;
    blocked: bigint;
    upload: bigint;
    download: bigint;
    uploadKnown: bigint;
    downloadKnown: bigint;
    lastObserved: bigint | null;
    users: bigint;
    devices: bigint;
};
type Partition = {
    reportDate: string;
    sourceRevision: bigint;
    publishedRevision: bigint;
    definitionVersion: number;
    status: string;
    publishedAt: Date | null;
    excludedSessionRows: bigint;
};
type Window = {
    start: bigint;
    end: bigint;
    category: string;
    finishedAt: Date | null;
};
type Tx = Prisma.TransactionClient;
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value, (_k, v) => typeof v === 'bigint' ? v.toString() : v)).digest('base64url');
const text = (value: unknown, name: string, max = 512) => { if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u001f]/.test(value))
    throw new BadRequestException(`Invalid ${name}.`); return value.trim(); };
function identity(value: unknown, kind: 'user' | 'device') {
    if (value === undefined)
        return null;
    const key = text(value, kind, 150);
    if (key === `unknown:${kind}` || new RegExp(`^cf-${kind}:[a-z0-9_-]{1,128}$`).test(key) || kind === 'user' && /^email-unresolved:[a-f0-9]{64}$/.test(key))
        return key;
    throw new BadRequestException(`Invalid ${kind} identity.`);
}
const asDate = (ms: bigint) => new Date(Number(ms)).toISOString();
const dateShift = (date: string, days: number) => reportDate(reportBounds(date).start + BigInt(days) * dayMs);
function coverageWindows(windows:Window[]) {
    return Object.fromEntries(sources.map(source=>[source,windows.filter(w=>w.category===source)
        .sort((a,b)=>a.start<b.start?-1:a.start>b.start?1:0).map(w=>({windowStart:new Date(Number(w.start)),windowEnd:new Date(Number(w.end))}))]));
}
function coverage(start: bigint, end: bigint, windows: ReturnType<typeof coverageWindows>) {
    return Object.fromEntries(sources.map(source => [source, logWindowCoverage(Number(start), Number(end),windows[source])]));
}
async function resolveScope(tx: Tx, accountId: string, q: ReadinessQuery, labels: AnalyticsLabels = {}) {
    const userKey = identity(q.userKey, 'user'), deviceKey = identity(q.deviceKey, 'device');
    const preset = q.preset ?? '7';
    if (!['24h', '7', '30', '90', '365', 'custom'].includes(preset))
        throw new BadRequestException('Choose a supported reporting period.');
    const cutoff = gatewayLogRetentionCutoff(), today = reportDate(BigInt(Date.now()));
    const [partitions, explorer, legacy, slots] = await Promise.all([
        tx.analyticsPartition.findMany({ where: { accountId, reportDate: { gte: reportDate(cutoff), lte: today } }, orderBy: { reportDate: 'asc' } }),
        tx.gatewayLogExplorerWindow.findMany({ where: { accountId, kind: { not: 'replay' }, status: { in: ['SUCCESS', 'GAP'] }, endMs: { gt: cutoff } },
            select: { category: true, availableFromMs: true, endMs: true, finishedAt: true } }),
        tx.gatewayLogImportWindow.findMany({ where: { accountId, status: 'SUCCESS', windowEnd: { gt: new Date(Number(cutoff)) } }, select: { category: true, windowStart: true, windowEnd: true, finishedAt: true } }),
        preset === '24h' ? tx.$queryRaw<{
            startMs: bigint;
            endMs: bigint;
        }[]> `SELECT startMs,endMs FROM GatewayLogExplorerWindow
      WHERE accountId=${accountId} AND kind<>'replay' AND status='SUCCESS' AND availableFromMs<=startMs AND endMs-startMs=86400000
      GROUP BY startMs,endMs HAVING COUNT(DISTINCT category)=4 ORDER BY endMs DESC LIMIT 2` : [],
    ]);
    const windows: Window[] = [...explorer.map(w => ({ category: w.category, start: w.availableFromMs, end: w.endMs, finishedAt: w.finishedAt })),
        ...legacy.map(w => ({ category: w.category, start: BigInt(w.windowStart.getTime()), end: BigInt(w.windowEnd.getTime()), finishedAt: w.finishedAt }))];
    const coverageBySource=coverageWindows(windows);
    let start: bigint, end: bigint, prefix = '', slotAvailable = true, previousSlot = false;
    const published = (p: Partition) => p.definitionVersion === 2 && p.publishedRevision > 0n;
    const current = (p: Partition) => published(p) && p.publishedRevision === p.sourceRevision && p.status === 'published';
    if (preset === '24h') {
        let selected: typeof slots[number] | undefined;
        for (const slot of slots) {
            const first = reportDate(slot.startMs), last = reportDate(slot.endMs - 1n), dates = first === last ? 1 : 2;
            const markers = await tx.analyticsDailyDimension.count({ where: { accountId, kind: `window:${slot.endMs}:marker`, reportDate: { gte: first, lte: last } } });
            if (markers === dates && partitions.filter(p => p.reportDate >= first && p.reportDate <= last && published(p)).length === dates) {
                selected = slot;
                break;
            }
        }
        if (!selected) {
            slotAvailable = false;
            selected = slots[0];
        }
        previousSlot = !!selected && !!slots[0] && selected.endMs < slots[0].endMs;
        end = selected?.endMs ?? reportBounds(today).start;
        start = selected?.startMs ?? end - dayMs;
        prefix = `window:${end}:`;
    }
    else if (preset === 'custom' || q.start !== undefined || q.end !== undefined) {
        try {
            start = reportBounds(text(q.start, 'start date', 10)).start;
            end = reportBounds(text(q.end, 'end date', 10)).end;
        }
        catch {
            throw new BadRequestException('Choose valid local calendar dates.');
        }
        if (end <= start || end - start > 365n * dayMs || end > reportBounds(today).end || end <= cutoff)
            throw new BadRequestException('Choose up to 365 retained reporting days.');
    }
    else {
        const days = Number(preset);
        const last = [...partitions].reverse().find(p => p.reportDate < today && current(p) && Object.values(coverage(reportBounds(p.reportDate).start, reportBounds(p.reportDate).end, coverageBySource)).every(v => v === 'complete'));
        let selectedEnd = last?.reportDate ?? dateShift(today, -1);
        // Prefer the latest contiguous complete seven-day period.
        if (days === 7) {
            for (const p of [...partitions].reverse()) {
                if (p.reportDate >= today)
                    continue;
                const first = dateShift(p.reportDate, -6);
                const span = partitions.filter(row => row.reportDate >= first && row.reportDate <= p.reportDate && current(row));
                if (span.length === 7 && Object.values(coverage(reportBounds(first).start, reportBounds(p.reportDate).end, coverageBySource)).every(v => v === 'complete')) {
                    selectedEnd = p.reportDate;
                    break;
                }
            }
        }
        end = reportBounds(selectedEnd).end;
        start = end - BigInt(days) * dayMs;
    }
    const first = reportDate(start), last = reportDate(end - 1n);
    const selected = partitions.filter(p => p.reportDate >= first && p.reportDate <= last);
    const valid = selected.filter(published), fresh = selected.filter(current);
    const expected = Number((reportBounds(last).end - reportBounds(first).start) / dayMs);
    const sourceCoverage = coverage(start, end, coverageBySource);
    if (start < cutoff)
        for (const source of sources)
            if (sourceCoverage[source] === 'complete')
                sourceCoverage[source] = 'partial';
    const [users, apps] = await Promise.all([tx.user.findMany({ select: { id: true, email: true, name: true }, orderBy: { id: 'asc' } }),
        tx.application.findMany({ select: { id: true, name: true, logoUrl: true }, orderBy: { id: 'asc' } })]);
    const revision = digest([accountId, start, end, selected.map(p => [p.reportDate, p.publishedRevision, p.definitionVersion, p.sourceRevision, p.status]), sourceCoverage, users, apps, labels]);
    if (q.revision !== undefined && q.revision !== revision)
        throw new ConflictException('Analytics publication changed. Reload the selected view.');
    const stale = previousSlot || valid.some(p => !current(p));
    const excluded = prefix && slotAvailable ? (await tx.analyticsDailyDimension.aggregate({ where: { accountId, kind: prefix + 'marker', reportDate: { gte: first, lte: last } }, _sum: { eventCount: true } }))._sum.eventCount ?? 0n :
        valid.reduce((n, p) => n + p.excludedSessionRows, 0n);
    const status: AnalyticsReadScope['status'] = !slotAvailable || !valid.length ? 'unavailable' : stale ? 'stale' : fresh.length === expected && start >= cutoff && excluded === 0n && Object.values(sourceCoverage).every(v => v === 'complete') ? 'published' : 'partial';
    const availableDates = slotAvailable ? valid.map(p => p.reportDate) : [];
    const base = Prisma.sql `"accountId"=${accountId} AND "reportDate" IN (${availableDates.length ? Prisma.join(availableDates) : 'no-published-dates'})
    ${userKey ? Prisma.sql `AND "userKey"=${userKey}` : Prisma.empty} ${deviceKey ? Prisma.sql `AND "deviceKey"=${deviceKey}` : Prisma.empty}`;
    const dates = Array.from({ length: expected }, (_, index) => dateShift(first, index));
    const periodCoverage = dates.map(date => {
        const p = selected.find(row => row.reportDate === date);
        const from = reportBounds(date).start > start ? reportBounds(date).start : start;
        const sourcesForDate = coverage(from, reportBounds(date).end < end ? reportBounds(date).end : end, coverageBySource);
        if (from < cutoff)
            for (const source of sources)
                if (sourcesForDate[source] === 'complete')
                    sourcesForDate[source] = 'partial';
        return { date, status: !p || !published(p) || !slotAvailable ? 'unavailable' : current(p) ? 'published' : 'stale', sources: sourcesForDate };
    });
    const latestPublishedAt = valid.map(p => p.publishedAt?.toISOString()).filter(Boolean).sort().at(-1) ?? null;
    const lastImportAt = windows.filter(w => w.start < end && w.end > start).map(w => w.finishedAt?.toISOString()).filter(Boolean).sort().at(-1) ?? null;
    return { accountId, start, end, first, last, prefix, base, userKey, deviceKey, revision, status, sourceCoverage, periodCoverage,
        publishedDays: valid.length, requestedDays: expected, latestPublishedAt, lastImportAt, excludedSessionRows: excluded.toString(), retentionTruncated: start < cutoff };
}
type Scope = Awaited<ReturnType<typeof resolveScope>>;
function scopeDto(s: Scope): AnalyticsReadScope {
    return { from: asDate(s.start), to: asDate(s.end), timeZone: 'Asia/Kolkata', revision: s.revision, status: s.status,
        sourceCoverage: s.sourceCoverage, periodCoverage: s.periodCoverage, publishedDays: s.publishedDays, requestedDays: s.requestedDays,
        latestPublishedAt: s.latestPublishedAt, lastImportAt: s.lastImportAt, excludedSessionRows: s.excludedSessionRows, retentionTruncated: s.retentionTruncated,
        filters: { userKey: s.userKey, deviceKey: s.deviceKey } };
}
const sums = Prisma.sql `COALESCE(SUM("eventCount"),0) AS events,COALESCE(SUM("blockedCount"),0) AS blocked,
  COALESCE(SUM("uploadBytes"),0) AS upload,COALESCE(SUM("downloadBytes"),0) AS download,
  COALESCE(SUM("uploadKnown"),0) AS "uploadKnown",COALESCE(SUM("downloadKnown"),0) AS "downloadKnown",
  MAX("lastObservedMs") AS "lastObserved", COUNT(DISTINCT CASE WHEN "userKey" NOT LIKE 'unknown:%' THEN "userKey" END) AS users,
  COUNT(DISTINCT CASE WHEN "deviceKey" NOT LIKE 'unknown:%' THEN "deviceKey" END) AS devices`;
function serialize(r: Row) {
    return { key: r.key, dataset: r.dataset, action: r.action, events: r.events.toString(), blocked: r.blocked.toString(),
        uploadBytes: r.upload.toString(), downloadBytes: r.download.toString(), uploadKnown: r.uploadKnown.toString(), downloadKnown: r.downloadKnown.toString(),
        activeUsers: Number(r.users), activeDevices: Number(r.devices), lastObservedAt: r.lastObserved === null ? null : asDate(r.lastObserved) };
}
function coreSource(s: Scope) {
    return s.prefix ? { table: Prisma.raw('"AnalyticsDailyDimension"'), where: Prisma.sql `${s.base} AND "kind"=${s.prefix + 'core'}` } :
        { table: Prisma.raw('"AnalyticsDailyCore"'), where: s.base };
}
async function coreTotals(tx: Tx, s: Scope) { const c = coreSource(s); return tx.$queryRaw<Row[]> `SELECT 'all' AS key,dataset,action,${sums} FROM ${c.table} WHERE ${c.where} GROUP BY dataset,action ORDER BY dataset,action`; }
const pairs: Record<string, string> = { 'service:route': 'serviceRoute', 'service:host': 'serviceHost', 'service:policy': 'servicePolicy', 'service:closeReason': 'serviceCloseReason', 'service:tcpCloseOutcome': 'serviceTcpOutcome', 'policy:host': 'policyHost', 'policy:category': 'policyCategory', 'policy:threatEvidence': 'policyThreatEvidence', 'internetApplication:host': 'internetApplicationHost',
    'application:host': 'applicationHost', 'application:domain': 'applicationDomain', 'application:category': 'applicationCategory', 'host:category': 'hostCategory', 'domain:category': 'domainCategory' };
function grouping(s: Scope, dimension: string, context?: string, contextKey?: string) {
    const identityColumn = dimension === 'user' ? 'userKey' : dimension === 'device' ? 'deviceKey' : null;
    if (context) {
        if (!contextKey)
            throw new BadRequestException('Choose a contextual filter value.');
        if (!dimensions.includes(context as typeof dimensions[number]))
            throw new BadRequestException('Unsupported context.');
        if (identityColumn || dimension === context) {
            return { table: Prisma.raw('"AnalyticsDailyDimension"'), where: Prisma.sql `${s.base} AND "kind"=${s.prefix + context} AND "dimensionKey"=${contextKey}`,
                key: Prisma.raw(identityColumn ? `"${identityColumn}"` : '"dimensionKey"') };
        }
        const pair = pairs[`${context}:${dimension}`], reverse = pairs[`${dimension}:${context}`];
        if (!pair && !reverse)
            throw new BadRequestException('This contextual ranking is unavailable for the published aggregate grain.');
        return { table: Prisma.raw('"AnalyticsDailyDimension"'), where: Prisma.sql `${s.base} AND "kind"=${s.prefix + (pair ?? reverse)} AND json_extract("dimensionKey",${pair ? '$[0]' : '$[1]'})=${contextKey}`,
            key: Prisma.sql `json_extract("dimensionKey",${pair ? '$[1]' : '$[0]'})` };
    }
    if (identityColumn) {
        const c = coreSource(s);
        return { ...c, key: Prisma.raw(`"${identityColumn}"`) };
    }
    return { table: Prisma.raw('"AnalyticsDailyDimension"'), where: Prisma.sql `${s.base} AND "kind"=${s.prefix + dimension}`, key: Prisma.raw('"dimensionKey"') };
}
async function displayReferences(tx: Tx, s: Scope, kind: string, keys: string[], labels: AnalyticsLabels) {
    const byKey = new Map<string, {
        label: string;
        email?: string;
        logoUrl?: string | null;
        applicationId?: string;
        historical?: boolean;
        recordedLabel?: string;
    }>();
    if (!keys.length)
        return byKey;
    if (kind === 'service') {
        const ids = keys.filter(k => k.startsWith('app:')).map(k => k.slice(4));
        const [apps, history] = await Promise.all([tx.application.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, logoUrl: true } }),
            tx.analyticsApplicationMapping.findMany({ where: { accountId: s.accountId, applicationId: { in: ids } }, select: { applicationId: true, historicalName: true }, orderBy: { verifiedThroughMs: 'desc' } })]);
        for (const row of history)
            if (row.historicalName && !byKey.has('app:' + row.applicationId))
                byKey.set('app:' + row.applicationId, { label: row.historicalName, historical: true });
        for (const app of apps)
            byKey.set('app:' + app.id, { label: app.name, logoUrl: app.logoUrl, applicationId: app.id });
        for (const [key, label] of [['other:internet', 'Other internet'], ['other:private', 'Other private'], ['ambiguous:service', 'Ambiguous'], ['unknown:service', 'Unclassified']])
            byKey.set(key, { label });
    }
    else if (kind === 'user' || kind === 'device') {
        const column = Prisma.raw(kind === 'user' ? '"userKey"' : '"deviceKey"');
        const rows = await tx.$queryRaw<{
            key: string;
            label: string;
            last: bigint;
        }[]> `SELECT ${column} AS key,dimensionKey AS label,MAX(lastObservedMs) AS last
      FROM AnalyticsDailyDimension WHERE ${s.base} AND kind=${s.prefix + (kind === 'user' ? 'emailLabel' : 'deviceLabel')} AND ${column} IN (${Prisma.join(keys)})
      GROUP BY ${column},dimensionKey ORDER BY last DESC,label ASC`;
        const users = kind === 'user' ? await tx.user.findMany({ select: { name: true, email: true } }) : [];
        const normalized = new Map<string, typeof users>();
        for (const u of users) {
            const key = u.email.trim().toLowerCase();
            normalized.set(key, [...(normalized.get(key) ?? []), u]);
        }
        for (const row of rows) {
            if (byKey.has(row.key))
                continue;
            const matched = normalized.get(row.label.trim().toLowerCase());
            byKey.set(row.key, kind === 'user' ? { label: matched?.length === 1 && matched[0].name.trim() ? matched[0].name.trim() : row.label, email: row.label } : { label: row.label });
        }
        if (kind === 'device')
            for (const row of labels.devices ?? [])
                byKey.set('cf-device:' + row.id.toLowerCase(), { label: row.name });
        byKey.set(`unknown:${kind}`, { label: `Unknown ${kind}` });
    }
    else if (kind === 'policy') {
        const records = await tx.$queryRaw<{
            value: string;
        }[]> `SELECT dimensionKey AS value FROM AnalyticsDailyDimension
      WHERE ${s.base} AND kind=${s.prefix + 'policyLabel'} AND json_extract(dimensionKey,'$[0]') IN (${Prisma.join(keys)})
      GROUP BY dimensionKey ORDER BY MAX(lastObservedMs) DESC`;
        for (const item of records) {
            const [key, label] = JSON.parse(item.value);
            if (!byKey.has(key))
                byKey.set(key, { label, recordedLabel: label });
        }
        for (const row of labels.policies ?? [])
            byKey.set(row.id, { ...byKey.get(row.id), label: row.name });
    }
    else if (['application', 'attributedApplication', 'internetApplication', 'internet:application'].includes(kind)) {
        for (const row of labels.applications ?? [])
            byKey.set(String(row.id), { label: row.name });
    }
    else if (['category', 'matchedCategory', 'internet:category'].includes(kind))
        for (const row of labels.categories ?? [])
            byKey.set(String(row.id), { label: row.name });
    return byKey;
}
function validateRanking(q: ReadinessQuery) {
    const dimension = q.dimension ?? 'service';
    if (!dimensions.includes(dimension as typeof dimensions[number]))
        throw new BadRequestException('Unsupported analytics dimension.');
    const dataset = q.dataset ?? (['service', 'user', 'device', 'internetApplication', 'attributedApplication', 'route', 'destination', 'closeReason', 'tcpCloseOutcome', 'serviceEvidence'].includes(dimension) ? 'sessions' : 'dns');
    if (!sources.includes(dataset as typeof sources[number]) && !(dataset === 'all' && ['user', 'device'].includes(dimension)))
        throw new BadRequestException('Unsupported dataset.');
    const metric = q.metric ?? (dataset === 'sessions' ? 'bytes' : 'events');
    if (!['bytes', 'events', 'blocked', 'upload', 'download'].includes(metric))
        throw new BadRequestException('Unsupported metric.');
    if (dataset !== 'sessions' && dataset !== 'all' && ['bytes', 'upload', 'download'].includes(metric))
        throw new BadRequestException('Bandwidth is available for completed sessions only.');
    const sort = q.sort ?? 'desc';
    if (!['asc', 'desc', 'name'].includes(sort))
        throw new BadRequestException('Unsupported ranking order.');
    if (q.action !== undefined && !actions.includes(q.action))
        throw new BadRequestException('Unsupported action.');
    const limit = q.limit === undefined ? 10 : Number(q.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100)
        throw new BadRequestException('Choose 1–100 entries.');
    return { dimension, dataset, metric, sort, limit };
}
async function ranking(tx: Tx, s: Scope, q: ReadinessQuery, labels: AnalyticsLabels): Promise<AnalyticsRankingResult> {
    const { dimension, dataset, metric, sort, limit } = validateRanking(q);
    const context = q.context === undefined ? undefined : text(q.context, 'context', 64), contextKey = q.contextKey === undefined ? undefined : text(q.contextKey, 'context key');
    if (contextKey && !context)
        throw new BadRequestException('Choose a contextual dimension.');
    const g = grouping(s, dimension, context, contextKey);
    if (q.configuredOnly !== undefined && (q.configuredOnly !== 'true' || dimension !== 'service'))
        throw new BadRequestException('Unsupported configured-service filter.');
    const where = Prisma.sql `${g.where} ${dataset !== 'all' ? Prisma.sql `AND dataset=${dataset}` : Prisma.empty} ${q.action ? Prisma.sql `AND action=${q.action}` : Prisma.empty}
    ${q.configuredOnly ? Prisma.sql `AND ${g.key} LIKE 'app:%'` : Prisma.empty}`;
    const signature = digest([s.revision, s.userKey, s.deviceKey, dimension, dataset, metric, sort, context, contextKey, q.action, q.configuredOnly, limit]);
    let offset = 0;
    if (q.cursor !== undefined) {
        try {
            const decoded = JSON.parse(Buffer.from(text(q.cursor, 'cursor', 512), 'base64url').toString());
            if (decoded[0] !== signature || !Number.isInteger(decoded[1]) || decoded[1] < 0 || decoded[1] > 100000)
                throw Error();
            offset = decoded[1];
        }
        catch {
            throw new ConflictException('Ranking cursor expired or does not match this scope.');
        }
    }
    const measure = Prisma.raw(({ bytes: 'upload+download', events: 'events', blocked: 'blocked', upload: 'upload', download: 'download' })[metric]!);
    // For human-named reference dimensions, resolve labels in bounded lookup batches before sorting.
    const nameKeys = ['user', 'device', 'service', 'policy', 'application', 'attributedApplication', 'internetApplication', 'category', 'matchedCategory', 'internet:application', 'internet:category'];
    const names: Record<string, string> = {};
    if (sort === 'name' && nameKeys.includes(dimension)) {
        const keys = await tx.$queryRaw<{
            key: string;
        }[]> `SELECT DISTINCT ${g.key} AS key FROM ${g.table} WHERE ${where} LIMIT 10001`;
        if (keys.length > 10000)
            throw new BadRequestException('Choose a narrower scope to sort by display name.');
        for (let i = 0; i < keys.length; i += 200) {
            const refs = await displayReferences(tx, s, dimension, keys.slice(i, i + 200).map(r => r.key), labels);
            for (const [key, value] of refs)
                names[key] = value.label;
        }
    }
    const order = sort === 'name' ? Prisma.sql `COALESCE(n.value,r.key) COLLATE NOCASE ASC,r.key ASC` : Prisma.sql `${measure} ${Prisma.raw(sort === 'asc' ? 'ASC' : 'DESC')},r.key ASC`;
    const labelJoin=sort==='name'?Prisma.sql`LEFT JOIN json_each(${JSON.stringify(names)}) n ON n.key=r.key`:Prisma.empty;
    const rows = await tx.$queryRaw<Row[]> `WITH ranked AS (SELECT ${g.key} AS key,${dataset} AS dataset,'All' AS action,${sums}
    FROM ${g.table} WHERE ${where} GROUP BY ${g.key}) SELECT r.* FROM ranked r
    ${labelJoin} ORDER BY ${order} LIMIT ${limit + 1} OFFSET ${offset}`;
    const denom = await tx.$queryRaw<(Row&{n:bigint})[]> `SELECT 'total' AS key,${dataset} AS dataset,'All' AS action,${sums},COUNT(DISTINCT ${g.key}) AS n FROM ${g.table} WHERE ${where}`;
    const page = rows.slice(0, limit), references = await displayReferences(tx, s, dimension, page.map(r => r.key), labels);
    return { dimension, dataset, metric, sort, sortMeaning: sort === 'name' ? 'display-name' : 'numeric-metric', context, contextKey, totalRows: Number(denom[0].n),
        denominator: serialize(denom[0]), entries: page.map(r => ({ ...serialize(r), ...(references.get(r.key) ?? { label: r.key }) })),
        nextCursor: rows.length > limit ? Buffer.from(JSON.stringify([signature, offset + limit])).toString('base64url') : null };
}
async function trend(tx: Tx, s: Scope, context?: {
    kind: string;
    key: string;
}, q: ReadinessQuery = {}) {
    const filter = Prisma.sql `${q.dataset ? Prisma.sql `AND dataset=${q.dataset}` : Prisma.empty} ${q.action ? Prisma.sql `AND action=${q.action}` : Prisma.empty}`;
    if (context) {
        const g = grouping(s, context.kind, context.kind, context.key);
        return (await tx.$queryRaw<Row[]> `SELECT reportDate AS key,dataset,'All' AS action,${sums} FROM ${g.table} WHERE ${g.where} ${filter} GROUP BY reportDate,dataset ORDER BY reportDate,dataset`).map(serialize);
    }
    if (s.prefix) {
        return (await tx.$queryRaw<Row[]> `SELECT dimensionKey AS key,dataset,'All' AS action,${sums} FROM AnalyticsDailyDimension WHERE ${s.base} AND kind=${s.prefix + 'hour'} ${filter} GROUP BY dimensionKey,dataset ORDER BY dimensionKey,dataset`).map(serialize);
    }
    const c = coreSource(s);
    return (await tx.$queryRaw<Row[]> `SELECT reportDate AS key,dataset,'All' AS action,${sums} FROM ${c.table} WHERE ${c.where} ${filter} GROUP BY reportDate,dataset ORDER BY reportDate,dataset`).map(serialize);
}
async function heatmap(tx: Tx, s: Scope) {
    const table = s.prefix ? Prisma.raw('"AnalyticsDailyDimension"') : Prisma.raw('"AnalyticsHourlyCore"');
    const hour = s.prefix ? Prisma.raw('CAST("dimensionKey" AS INTEGER)') : Prisma.raw('"hourStartMs"');
    const rows = await tx.$queryRaw<{
        weekday: string;
        hour: string;
        dataset: string;
        events: bigint;
    }[]> `
    SELECT strftime('%w',(${hour}+19800000)/1000,'unixepoch') AS weekday,
      strftime('%H',(${hour}+19800000)/1000,'unixepoch') AS hour,dataset,SUM(eventCount) AS events
    FROM ${table} WHERE ${s.base} ${s.prefix ? Prisma.sql `AND kind=${s.prefix + 'hour'}` : Prisma.empty}
    GROUP BY weekday,hour,dataset ORDER BY weekday,hour,dataset`;
    return rows.map(r => ({ ...r, weekday: Number(r.weekday), hour: Number(r.hour), events: r.events.toString() }));
}
async function measurements(tx: Tx, s: Scope) {
    const rows = await tx.$queryRaw<{
        dataset: string;
        measure: string;
        count: bigint;
        sum: bigint;
        min: bigint | null;
        max: bigint | null;
    }[]> `
    SELECT dataset,measure,SUM(sampleCount) AS count,SUM(sampleSum) AS sum,MIN(sampleMin) AS min,MAX(sampleMax) AS max
    FROM AnalyticsDailyMeasurement WHERE ${s.base} AND ${s.prefix ? Prisma.sql `measure LIKE ${s.prefix + '%'}` : Prisma.sql `measure NOT LIKE 'window:%'`}
    GROUP BY dataset,measure ORDER BY dataset,measure`;
    return rows.map(r => ({ dataset: r.dataset, measure: r.measure.slice(s.prefix.length), sampleCount: r.count.toString(), sampleSum: r.sum.toString(),
        minimum: r.min?.toString() ?? null, maximum: r.max?.toString() ?? null, average: r.count ? Number(r.sum * 1000n / r.count) / 1000 : null }));
}
async function protection(tx: Tx, s: Scope, totals: Row[], policy?: string) {
    const groups = policy ? grouping(s, 'threatEvidence', 'policy', policy) : grouping(s, 'threatEvidence');
    const evidence = await tx.$queryRaw<{
        dataset: string;
        key: string;
        n: bigint;
    }[]> `SELECT dataset,${groups.key} AS key,SUM(eventCount) AS n
    FROM ${groups.table} WHERE ${groups.where} GROUP BY dataset,${groups.key}`;
    return sources.filter(source => source !== 'sessions').map(dataset => {
        const rows = totals.filter(r => r.dataset === dataset), blocked = rows.reduce((n, r) => n + r.blocked, 0n);
        const known = rows.filter(r => !['Other', 'Unknown'].includes(r.action)).reduce((n, r) => n + r.events, 0n);
        const all = rows.reduce((n, r) => n + r.events, 0n);
        const threats = evidence.find(r => r.dataset === dataset && r.key === 'recorded-threat')?.n ?? 0n;
        const nonThreats = evidence.find(r => r.dataset === dataset && r.key === 'no-listed-threat')?.n ?? 0n;
        return { dataset, blocked: blocked.toString(), knownOutcomes: known.toString(), unknownOutcomes: (all - known).toString(),
            threatCategoryBlocks: threats.toString(), unknownThreatEvidence: (blocked > threats + nonThreats ? blocked - threats - nonThreats : 0n).toString() };
    });
}
export async function readAnalyticsOverview(prisma: PrismaService, accountId: string, q: ReadinessQuery, labels: AnalyticsLabels = {}): Promise<AnalyticsOverviewResult> {
    if (q.context || q.contextKey || q.action)
        throw new BadRequestException('Overview supports date, member, device and application ranking metric filters.');
    return prisma.$transaction(async (tx) => {
        const s = await resolveScope(tx, accountId, q, labels), totals = await coreTotals(tx, s);
        const c = coreSource(s), identityRows = await tx.$queryRaw<Row[]> `SELECT 'all' AS key,'all' AS dataset,'All' AS action,${sums} FROM ${c.table} WHERE ${c.where}`;
        const compositionRows = await tx.$queryRaw<Row[]> `SELECT CASE WHEN dimensionKey LIKE 'app:%' THEN 'configured' ELSE dimensionKey END AS key,'sessions' AS dataset,'All' AS action,${sums}
      FROM AnalyticsDailyDimension WHERE ${s.base} AND kind=${s.prefix + 'service'} AND dataset='sessions' GROUP BY 1`;
        const session = totals.filter(r => r.dataset === 'sessions');
        for (const field of ['events', 'upload', 'download', 'uploadKnown', 'downloadKnown'] as const) {
            if (session.reduce((n, r) => n + r[field], 0n) !== compositionRows.reduce((n, r) => n + r[field], 0n))
                throw new ConflictException('Published service measures do not reconcile. Wait for analytics to refresh.');
        }
        const empty = (key: string): Row => ({ key, dataset: 'sessions', action: 'All', events: 0n, blocked: 0n, upload: 0n, download: 0n, uploadKnown: 0n, downloadKnown: 0n, lastObserved: null, users: 0n, devices: 0n });
        const composition = ['configured', 'other:internet', 'other:private', 'ambiguous:service', 'unknown:service'].map(key => serialize(compositionRows.find(r => r.key === key) ?? empty(key)));
        const eventRanking = q.dataset && q.dataset !== 'sessions';
        const rankQueries = [eventRanking ? { dimension: 'application', dataset: q.dataset, metric: q.metric ?? 'events' } : { dimension: 'internetApplication', dataset: 'sessions', metric: q.metric ?? 'bytes' },
            { dimension: 'user', dataset: 'sessions', metric: 'bytes' }, { dimension: 'device', dataset: 'sessions', metric: 'bytes' }, { dimension: 'service', dataset: 'sessions', configuredOnly: 'true', metric: 'bytes' }];
        const ranks = await Promise.all(rankQueries.map(r => ranking(tx, s, { ...r, limit: '5' }, labels)));
        const scope = scopeDto(s);
        return { scope, totals: totals.map(serialize), activeUsers: s.status === 'unavailable' ? null : Number(identityRows[0]?.users ?? 0n), activeDevices: s.status === 'unavailable' ? null : Number(identityRows[0]?.devices ?? 0n), composition: s.status === 'unavailable' ? [] : composition,
            series: { granularity: s.prefix ? 'hour' : 'day', entries: await trend(tx, s) }, rankings: ranks, applicationRankingScope: eventRanking ? 'all-gateway-event-incidence' : 'exclusive-other-internet-sessions',
            bandwidth: { eligibleSessions: session.reduce((n, r) => n + r.events, 0n).toString(), knownUpload: session.reduce((n, r) => n + r.uploadKnown, 0n).toString(), knownDownload: session.reduce((n, r) => n + r.downloadKnown, 0n).toString() },
            protection: await protection(tx, s, totals) };
    }, { timeout: 15000 });
}
export async function readAnalyticsRanking(prisma: PrismaService, accountId: string, q: ReadinessQuery, labels: AnalyticsLabels = {}) {
    return prisma.$transaction(async (tx) => { const s = await resolveScope(tx, accountId, q, labels); return { scope: scopeDto(s), ...await ranking(tx, s, q, labels) }; }, { timeout: 15000 });
}
export async function readAnalyticsEntities(prisma: PrismaService, accountId: string, q: ReadinessQuery, labels: AnalyticsLabels = {}) {
    return prisma.$transaction(async (tx) => {
        const s = await resolveScope(tx, accountId, q, labels), dimension = q.dimension ?? 'user';
        const result = await ranking(tx, s, { ...q, dimension, dataset: q.dataset ?? (['user', 'device'].includes(dimension) ? 'all' : dimension === 'service' ? 'sessions' : 'dns'), metric: q.metric ?? 'events' }, labels);
        if (dimension === 'user') {
            const [directory, observed] = await Promise.all([tx.user.findMany({ select: { id: true, name: true, email: true }, orderBy: { name: 'asc' } }),
                tx.$queryRaw<{
                    email: string;
                    key: string;
                }[]> `SELECT DISTINCT lower(trim(dimensionKey)) AS email,userKey AS key FROM AnalyticsDailyDimension
          WHERE ${s.base} AND kind=${s.prefix + 'emailLabel'} AND userKey NOT LIKE 'unknown:%'`]);
            return { scope: scopeDto(s), ...result, directory: directory.map(row => ({ ...row, displayName: row.name.trim() || row.email,
                    observedIdentityKeys: observed.filter(i => i.email === row.email.trim().toLowerCase()).map(i => i.key) })), populationMeaning: 'CloudGate directory references; WARP eligibility not established' };
        }
        if (dimension === 'device') {
            const c = coreSource(s), observed = await tx.$queryRaw<{
                key: string;
            }[]> `SELECT DISTINCT deviceKey AS key FROM ${c.table} WHERE ${c.where}`;
            const ids = new Set(observed.map(r => r.key));
            return { scope: scopeDto(s), ...result, inventory: (labels.devices ?? []).map(row => ({ ...row, key: `cf-device:${row.id.toLowerCase()}`, observed: ids.has(`cf-device:${row.id.toLowerCase()}`) })), populationMeaning: 'Current provider device references; recency is not online status' };
        }
        if (dimension === 'service')
            return { scope: scopeDto(s), ...result, configured: await tx.application.findMany({ select: { id: true, name: true, logoUrl: true, publicUrl: true, destinationUrl: true, exposureType: true }, orderBy: { name: 'asc' } }) };
        return { scope: scopeDto(s), ...result, populationMeaning: 'Recorded matches; historical policy eligibility is unavailable' };
    }, { timeout: 15000 });
}
export async function readAnalyticsDetails(prisma: PrismaService, accountId: string, kind: string, key: string, q: ReadinessQuery, labels: AnalyticsLabels = {}) {
    if (!dimensions.includes(kind as typeof dimensions[number]))
        throw new BadRequestException('Unsupported detail type.');
    if (q.context || q.contextKey)
        throw new BadRequestException('This additional detail filter is unsupported; select a contextual ranking.');
    key = text(key, 'detail key');
    if (kind === 'user' && q.userKey && q.userKey !== key || kind === 'device' && q.deviceKey && q.deviceKey !== key)
        throw new BadRequestException('Detail identity conflicts with selected scope.');
    return prisma.$transaction(async (tx) => {
        const s = await resolveScope(tx, accountId, { ...q, ...(kind === 'user' ? { userKey: key } : kind === 'device' ? { deviceKey: key } : {}) }, labels);
        const person = kind === 'user' || kind === 'device';
        const group = person ? coreSource(s) : grouping(s, kind, kind, key);
        if (q.action && !actions.includes(q.action) || q.dataset && !sources.includes(q.dataset as typeof sources[number]))
            throw new BadRequestException('Unsupported detail filter.');
        const filter = Prisma.sql `${q.dataset ? Prisma.sql `AND dataset=${q.dataset}` : Prisma.empty} ${q.action ? Prisma.sql `AND action=${q.action}` : Prisma.empty}`;
        const totals = await tx.$queryRaw<Row[]> `SELECT ${key} AS key,dataset,action,${sums} FROM ${group.table} WHERE ${group.where} ${filter} GROUP BY dataset,action ORDER BY dataset,action`;
        const ref = (await displayReferences(tx, s, kind, [key], labels)).get(key) ?? { label: key };
        const requested = ['user', 'device', 'host', 'policy', 'service', 'application', 'route', 'closeReason', 'tcpCloseOutcome', 'category'].filter(k => k !== kind && (person || k === 'user' || k === 'device' || pairs[`${kind}:${k}`]));
        const lists: Awaited<ReturnType<typeof ranking>>[] = [];
        for (const dimension of requested) {
            const dataset = q.dataset ?? (dimension === 'policy' || dimension === 'application' || kind === 'policy' ? 'dns' : 'sessions');
            lists.push(await ranking(tx, s, { dimension, dataset, limit: '10', action: q.action, ...(person ? {} : { context: kind, contextKey: key }) }, labels));
        }
        const entityFilter = kind === 'user' && key.startsWith('cf-user:') ? { userId: key.slice(8) } : kind === 'device' && key.startsWith('cf-device:') ? { deviceId: key.slice(10) } :
            kind === 'policy' ? { policyId: key } : kind === 'host' ? { target: key } : kind === 'domain' ? { grouping: 'domain', group: key } : null;
        const globalIdentity = { ...(s.userKey?.startsWith('cf-user:') ? { userId: s.userKey.slice(8) } : {}), ...(s.deviceKey?.startsWith('cf-device:') ? { deviceId: s.deviceKey.slice(10) } : {}) };
        const supportedIdentity = (!s.userKey || s.userKey.startsWith('cf-user:')) && (!s.deviceKey || s.deviceKey.startsWith('cf-device:'));
        const logDrilldown = entityFilter && supportedIdentity ? { path: '/logs', apiPath: '/api/v1/logs/events', params: { ...globalIdentity, ...entityFilter,
                from: String(s.start), until: String(s.end), ...(q.action && q.action !== 'Completed' ? { actions: q.action } : {}), ...(q.dataset && q.dataset !== 'sessions' ? { category: q.dataset } : {}) } } : null;
        const serviceMappings=kind==='service'&&key.startsWith('app:')?await tx.analyticsApplicationMapping.findMany({where:{accountId,applicationId:key.slice(4),validFromMs:{lt:s.end},verifiedThroughMs:{gt:s.start}},orderBy:{validFromMs:'desc'},take:100}):[];
        const relatedLogTargets=supportedIdentity?serviceMappings.filter(row=>row.kind==='host').map(row=>({meaning:'Matching hostname events; attribution may be ambiguous',path:'/logs',apiPath:'/api/v1/logs/events',
            params:{...globalIdentity,target:row.normalizedKey,from:String(row.validFromMs>s.start?row.validFromMs:s.start),until:String(row.verifiedThroughMs<s.end?row.verifiedThroughMs:s.end)}})):[];
        return { scope: scopeDto(s), kind, key, ...ref, detailFilters: { dataset: q.dataset ?? null, action: q.action ?? null }, totals: totals.map(serialize), series: await trend(tx, s, person ? undefined : { kind, key }, q), rankings: lists,
            measurements: person && !q.action && !q.dataset ? await measurements(tx, s) : [], heatmap: person && !q.action && !q.dataset ? await heatmap(tx, s) : [], logDrilldown,
            verifiedMappings:serviceMappings.map(row=>({kind:row.kind,normalizedKey:row.normalizedKey,from:asDate(row.validFromMs),through:asDate(row.verifiedThroughMs),provenance:row.provenance})),relatedLogTargets,
            managementPath: kind === 'service' && 'applicationId' in ref ? `/applications/${encodeURIComponent(ref.applicationId!)}` : kind === 'device' && key.startsWith('cf-device:') && labels.devices?.some(row=>row.id.toLowerCase()===key.slice(10)) ? `/devices/${encodeURIComponent(key.slice(10))}` : kind === 'policy' && !cloudflareGlobalPolicyIds.has(key) && labels.policies?.some(row=>row.id===key) ? `/firewall/${encodeURIComponent(key)}` : null,
            unsupported: ['Percentiles', ...(!person ? ['Contextual measurement distribution', 'Contextual hourly heatmap'] : []), ...(!logDrilldown ? ['Exact raw event drill-down for this entity'] : [])] };
    }, { timeout: 15000 });
}
export async function readAnalyticsDiagnostics(prisma: PrismaService, accountId: string, q: ReadinessQuery, labels: AnalyticsLabels = {}) {
    return prisma.$transaction(async (tx) => {
        const s = await resolveScope(tx, accountId, q, labels);
        const ranks: Awaited<ReturnType<typeof ranking>>[] = [];
        if (q.action || q.dataset && !sources.includes(q.dataset as typeof sources[number]))
            throw new BadRequestException('Unsupported diagnostic source or action filter.');
        if (q.context || q.contextKey) {
            if (!q.context || !q.contextKey || !['destination', 'closeReason', 'protocol', 'route'].includes(q.context))
                throw new BadRequestException('Unsupported diagnostic filter.');
            const dataset = q.context === 'protocol' ? 'network' : 'sessions';
            const result = await ranking(tx, s, { dimension: q.context, dataset, metric: 'events', context: q.context, contextKey: q.contextKey }, labels);
            return { scope: scopeDto(s), measurements: [], rankings: [result], unsupported: ['Contextual measurement distributions', 'Median', 'P95'] };
        }
        for (const [dimension, dataset] of [['rcode', 'dns'], ['httpStatus', 'http'], ['closeReason', 'sessions'], ['tcpCloseOutcome', 'sessions'], ['protocol', 'network'], ['port', 'network'], ['destination', 'sessions'], ['route', 'sessions']]) {
            if (!q.dataset || q.dataset === dataset)
                ranks.push(await ranking(tx, s, { dimension, dataset, metric: 'events', limit: '10' }, labels));
        }
        return { scope: scopeDto(s), measurements: (await measurements(tx, s)).filter(row => !q.dataset || row.dataset === q.dataset), rankings: ranks, unsupported: ['Median', 'P95', 'Contextual measurement distributions'] };
    }, { timeout: 15000 });
}
export async function readAnalyticsSecurity(prisma: PrismaService, accountId: string, q: ReadinessQuery, labels: AnalyticsLabels = {}) {
    return prisma.$transaction(async (tx) => {
        const s = await resolveScope(tx, accountId, q, labels);
        if (q.context && q.context !== 'policy' || q.contextKey && !q.context || q.context && !q.contextKey)
            throw new BadRequestException('Choose a verified policy context.');
        const dataset = q.dataset ?? 'dns';
        if (!['dns', 'network', 'http'].includes(dataset))
            throw new BadRequestException('Choose a Gateway event source.');
        if (q.action && !actions.includes(q.action))
            throw new BadRequestException('Unsupported action.');
        const context = q.contextKey ? { context: 'policy', contextKey: text(q.contextKey, 'policy key') } : {};
        const c = q.contextKey ? grouping(s, 'policy', 'policy', q.contextKey) : coreSource(s);
        const totals = await tx.$queryRaw<Row[]> `SELECT 'all' AS key,dataset,action,${sums} FROM ${c.table} WHERE ${c.where}
      AND dataset<>'sessions' GROUP BY dataset,action ORDER BY dataset,action`;
        const blocked = await tx.$queryRaw<{
            n: bigint;
        }[]> `SELECT COUNT(DISTINCT CASE WHEN deviceKey NOT LIKE 'unknown:%' THEN deviceKey END) AS n
      FROM ${c.table} WHERE ${c.where} AND dataset<>'sessions' AND action='Block'`;
        const ranks = [] as AnalyticsRankingResult[];
        for (const dimension of ['policy', 'host', 'category', 'user', 'device'])
            ranks.push(await ranking(tx, s, { dimension, dataset, metric: 'events', action: q.action ?? 'Block', limit: '10', ...context }, labels));
        return { scope: scopeDto(s), dataset, action: q.action ?? 'Block', policyKey: q.contextKey ?? null, totals: totals.map(serialize),
            protection: await protection(tx, s, totals, q.contextKey), affectedDevices: Number(blocked[0]?.n ?? 0n), rankings: ranks,
            series: await trend(tx, s, q.contextKey ? { kind: 'policy', key: q.contextKey } : undefined, { dataset, action: q.action ?? 'Block' }),
            noMatchEligibility: 'unavailable-historical-policy-inventory' };
    }, { timeout: 15000 });
}
/** Internet Activity mixes verified session consumption with explicitly labelled Gateway event incidence. */
export async function readAnalyticsInternet(prisma: PrismaService, accountId: string, q: ReadinessQuery, labels: AnalyticsLabels = {}) {
    return prisma.$transaction(async (tx) => {
        const s = await resolveScope(tx, accountId, q, labels);
        const context = q.context, contextKey = q.contextKey === undefined ? undefined : text(q.contextKey, 'context key');
        if (context && !['application', 'host', 'domain', 'category'].includes(context) || !!context !== !!contextKey)
            throw new BadRequestException('Choose one supported internet context.');
        const dataset = q.dataset ?? 'dns';
        if (!['dns', 'network', 'http', 'sessions'].includes(dataset))
            throw new BadRequestException('Choose a supported source.');
        let byteWhere: Prisma.Sql | null = Prisma.sql `${s.base} AND dataset='sessions' AND kind=${s.prefix + 'service'} AND dimensionKey='other:internet'`;
        if (context === 'application')
            byteWhere = Prisma.sql `${s.base} AND dataset='sessions' AND kind=${s.prefix + 'internetApplication'} AND dimensionKey=${contextKey}`;
        else if (context === 'host')
            byteWhere = Prisma.sql `${s.base} AND dataset='sessions' AND kind=${s.prefix + 'internetApplicationHost'} AND json_extract(dimensionKey,'$[1]')=${contextKey}`;
        else if (context)
            byteWhere = null;
        const bytes = byteWhere ? (await tx.$queryRaw<Row[]> `SELECT 'internet' AS key,'sessions' AS dataset,'Completed' AS action,${sums}
      FROM AnalyticsDailyDimension WHERE ${byteWhere}`)[0] : null;
        const series = byteWhere ? (await tx.$queryRaw<Row[]> `SELECT reportDate AS key,'sessions' AS dataset,'Completed' AS action,${sums}
      FROM AnalyticsDailyDimension WHERE ${byteWhere} GROUP BY reportDate ORDER BY reportDate`).map(serialize) : [];
        // Route is an observed session property. It does not imply verified application attribution.
        // Keep it separate from the exclusive other:internet service bucket above.
        const routeWhere = Prisma.sql `${s.base} AND dataset='sessions' AND kind=${s.prefix + 'route'} AND dimensionKey='INTERNET'`;
        const routeBandwidth = !context ? (await tx.$queryRaw<Row[]> `SELECT 'INTERNET' AS key,'sessions' AS dataset,'Completed' AS action,${sums}
      FROM AnalyticsDailyDimension WHERE ${routeWhere}`)[0] : null;
        const routeSeries = !context ? await tx.$queryRaw<Row[]> `SELECT reportDate AS key,'sessions' AS dataset,'Completed' AS action,${sums}
      FROM AnalyticsDailyDimension WHERE ${routeWhere} GROUP BY reportDate ORDER BY reportDate` : [];
        const requests = [{ dimension: 'application', dataset: dataset === 'sessions' ? 'dns' : dataset }, { dimension: 'domain', dataset: 'dns' },
            { dimension: 'host', dataset: 'http' }, { dimension: 'category', dataset: dataset === 'sessions' ? 'dns' : dataset }];
        const rankings: AnalyticsRankingResult[] = [];
        const unavailable: string[] = [];
        for (const request of requests) {
            if (context && context !== request.dimension && !pairs[`${context}:${request.dimension}`] && !pairs[`${request.dimension}:${context}`]) {
                unavailable.push(request.dimension);
                continue;
            }
            rankings.push(await ranking(tx, s, { ...request, metric: 'events', limit: '5', context, contextKey }, labels));
        }
        if (!context || context === 'application' || context === 'host')
            rankings.push(await ranking(tx, s, { dimension: 'internetApplication', dataset: 'sessions', metric: 'bytes', limit: '5',
                ...(context === 'application' ? { context: 'internetApplication', contextKey } : context === 'host' ? { context: 'host', contextKey } : {}) }, labels));
        return { scope: scopeDto(s), byteScope: byteWhere ? 'exclusive-other-internet' : 'unsupported-context', bandwidth: s.status === 'unavailable' || s.sourceCoverage.sessions === 'unknown' || !bytes ? null : serialize(bytes),
            series, observedInternetRoute: s.status === 'unavailable' || s.sourceCoverage.sessions === 'unknown' || !routeBandwidth ? null : { bandwidth: serialize(routeBandwidth), series: routeSeries.map(serialize) }, rankings, eventScope: 'all-gateway-event-incidence', heatmap: context ? [] : await heatmap(tx, s), heatmapScope: context ? 'unavailable-context' : 'all-gateway-event-incidence',
            unsupported: unavailable, context: context ?? null, contextKey: contextKey ?? null };
    }, { timeout: 15000 });
}
