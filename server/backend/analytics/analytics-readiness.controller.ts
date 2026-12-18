import { BadRequestException, Body, Controller, Get, Header, Param, Post, Query, Injectable } from '@nestjs/common';
import { CloudflareService } from '../cloudflare/cloudflare.service';
import { PrismaService } from '../prisma.service';
import { readGatewayLogLabels } from '../logs/gateway-log-labels';
import { logServerError } from '../shared/server-logging';
import { readAnalyticsOverview, readAnalyticsRanking, readAnalyticsDetails, readAnalyticsDiagnostics, readAnalyticsEntities, readAnalyticsSecurity, readAnalyticsInternet, type AnalyticsLabels, type ReadinessQuery } from './analytics-readiness-query';
import type { CloudflareContentCategory } from '../cloudflare/cloudflare.types';
import { reviewOwnerMapping, type OwnerMappingReview } from './analytics-mapping-lifecycle';
@Injectable()
export class AnalyticsReferenceLabels {
    private cache?: {
        accountId: string;
        data: AnalyticsLabels;
        expiresAt: number;
        pending?: Promise<void>;
    };
    constructor(private readonly cloudflare: CloudflareService) { }
    get(accountId: string): AnalyticsLabels {
        if (this.cache?.accountId !== accountId)
            this.cache = { accountId, data: {}, expiresAt: 0 };
        const entry = this.cache;
        if (!entry.pending && Date.now() >= entry.expiresAt) {
            entry.pending = this.refresh(accountId, entry.data).then(data => { if (this.cache === entry)
                entry.data = data; })
                .catch(error => logServerError('AnalyticsReferenceLabels.refresh', error))
                .finally(() => { entry.pending = undefined; entry.expiresAt = Date.now() + 10 * 60000; });
        }
        return entry.data;
    }
    private async refresh(accountId: string, previous: AnalyticsLabels) {
        const [names, applications, categories] = await Promise.allSettled([
            readGatewayLogLabels(this.cloudflare, accountId), this.cloudflare.getGatewayAppTypes(), this.cloudflare.getContentCategories(),
        ]);
        if ((await this.cloudflare.getConfiguredAccountId()).trim().toLowerCase() !== accountId)
            return previous;
        const flatten = (rows: CloudflareContentCategory[]): {
            id: number;
            name: string;
        }[] => rows.flatMap(row => [{ id: row.id, name: row.name }, ...flatten(row.subcategories ?? [])]);
        const sorted = <T extends {
            id: string | number;
        }>(rows: T[]) => [...rows].sort((a, b) => String(a.id).localeCompare(String(b.id)));
        return {
            devices: names.status === 'fulfilled' && names.value.devices.length ? sorted(names.value.devices) : previous.devices,
            policies: names.status === 'fulfilled' && names.value.policies.length ? sorted(names.value.policies) : previous.policies,
            applications: applications.status === 'fulfilled' && applications.value.success && Array.isArray(applications.value.result) ? sorted(applications.value.result.map(row => ({ id: row.id, name: row.name }))) : previous.applications,
            categories: categories.status === 'fulfilled' && categories.value.success && Array.isArray(categories.value.result) ? sorted(flatten(categories.value.result)) : previous.categories,
        };
    }
}
@Controller('analytics')
export class AnalyticsReadinessController {
    constructor(private readonly prisma: PrismaService, private readonly cloudflare: CloudflareService, private readonly references: AnalyticsReferenceLabels) { }
    private async account() { const id = (await this.cloudflare.getConfiguredAccountId()).trim().toLowerCase(); if (!/^[a-f0-9]{32}$/.test(id))
        throw new BadRequestException('Configure a Cloudflare account first.'); return id; }
    @Get('overview')
    @Header('Cache-Control', 'no-store')
    async overview(
    @Query()
    query: ReadinessQuery) { const account = await this.account(); return { success: true, result: await readAnalyticsOverview(this.prisma, account, query, this.references.get(account)) }; }
    @Get('internet')
    @Header('Cache-Control', 'no-store')
    async internet(
    @Query()
    query: ReadinessQuery) { const account = await this.account(); return { success: true, result: await readAnalyticsInternet(this.prisma, account, query, this.references.get(account)) }; }
    @Get('rankings')
    @Header('Cache-Control', 'no-store')
    async rankings(
    @Query()
    query: ReadinessQuery) { const account = await this.account(); return { success: true, result: await readAnalyticsRanking(this.prisma, account, query, this.references.get(account)) }; }
    @Get('entities')
    @Header('Cache-Control', 'no-store')
    async entities(
    @Query()
    query: ReadinessQuery) {
        const account = await this.account();
        const dimension = query.dimension ?? 'user';
        if (!['user', 'device', 'service', 'policy'].includes(dimension))
            throw new BadRequestException('Choose an entity type.');
        return { success: true, result: await readAnalyticsEntities(this.prisma, account, { ...query, dimension }, this.references.get(account)) };
    }
    @Get('details/:kind/:key')
    @Header('Cache-Control', 'no-store')
    async details(
    @Param('kind')
    kind: string, 
    @Param('key')
    key: string, 
    @Query()
    query: ReadinessQuery) { const account = await this.account(); return { success: true, result: await readAnalyticsDetails(this.prisma, account, kind, key, query, this.references.get(account)) }; }
    @Get('diagnostics')
    @Header('Cache-Control', 'no-store')
    async diagnostics(
    @Query()
    query: ReadinessQuery) { const account = await this.account(); return { success: true, result: await readAnalyticsDiagnostics(this.prisma, account, query, this.references.get(account)) }; }
    @Get('security')
    @Header('Cache-Control', 'no-store')
    async security(
    @Query()
    query: ReadinessQuery) { const account = await this.account(); return { success: true, result: await readAnalyticsSecurity(this.prisma, account, query, this.references.get(account)) }; }
    @Get('mapping-review')
    @Header('Cache-Control', 'no-store')
    async mappingReview() {
        const accountId = await this.account();
        return { success: true, result: await this.prisma.$transaction(async (tx) => {
                const [applications, verified, partitions, candidates] = await Promise.all([tx.application.findMany({ select: { id: true, name: true, publicUrl: true, destinationUrl: true, accessAppId: true, tunnelId: true } }),
                    tx.analyticsApplicationMapping.findMany({ where: { accountId }, orderBy: { validFromMs: 'asc' } }), tx.analyticsPartition.findMany({ where: { accountId }, select: { reportDate: true }, orderBy: { reportDate: 'asc' } }),
                    tx.$queryRaw<{
                        applicationId: string;
                        dataset: string;
                        first: string;
                        last: string;
                        events: bigint;
                    }[]> `SELECT dimensionKey AS applicationId,dataset,
        MIN(reportDate) AS first,MAX(reportDate) AS last,SUM(eventCount) AS events FROM AnalyticsDailyDimension
        WHERE accountId=${accountId} AND kind='unverifiedCandidate' GROUP BY dimensionKey,dataset`]);
                return { applications, verified: verified.map(row => ({ ...row, validFromMs: row.validFromMs.toString(), verifiedThroughMs: row.verifiedThroughMs.toString(), retiredAtMs: row.retiredAtMs?.toString() ?? null })),
                    candidates: candidates.map(row => ({ ...row, events: row.events.toString() })),
                    retainedFrom: partitions[0]?.reportDate ?? null, retainedThrough: partitions.at(-1)?.reportDate ?? null, ownerVerificationRequired: candidates.length > 0 };
            }) };
    }
    @Post('mapping-review/verify')
    @Header('Cache-Control', 'no-store')
    async verifyMapping(@Body() body:OwnerMappingReview) {
        const account=await this.account();
        return {success:true,result:await reviewOwnerMapping(this.prisma,account,body)};
    }
}
