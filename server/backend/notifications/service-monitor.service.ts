import { BadRequestException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { parseStoredList } from '../applications/application-fields';
import { CloudflareService } from '../cloudflare/cloudflare.service';
import { PrismaService } from '../prisma.service';
import { SetupService } from '../setup/setup.service';
import { formatGatewayLogTime } from '../shared/gateway-log-time';
import { ApplicationExposureTypeEnum, type ServiceAlertSettings } from '../shared/types';
import { GatewayNotificationService } from './gateway-notification.service';
import { checkOrigin, monitoredOrigin, nextServiceSample, tunnelSample, type ServiceHealth } from './service-health';
import { logServerError, protectError } from '../shared/server-logging';

const intervalMs = 5 * 60_000;
const batchSize = 8;
const defaults: ServiceAlertSettings = { applicationOrigins: false, cloudflareTunnels: false };
type TargetKind = 'origin' | 'tunnel';
type Target = { id: string; name: string; kind: TargetKind; fingerprint: string; health: ServiceHealth };
type QueueAlert = Awaited<ReturnType<GatewayNotificationService['prepareServiceAlerts']>>;

function preferences(value: unknown): ServiceAlertSettings | null {
  if (!value || typeof value !== 'object' || !('applicationOrigins' in value) || !('cloudflareTunnels' in value) ||
      typeof value.applicationOrigins !== 'boolean' || typeof value.cloudflareTunnels !== 'boolean') return null;
  return { applicationOrigins: value.applicationOrigins, cloudflareTunnels: value.cloudflareTunnels };
}

function readPreferences(value?: string) {
  if (!value) return defaults;
  try { return preferences(JSON.parse(value)) ?? defaults; } catch (error) {
    logServerError('ServiceMonitorService.readPreferences', protectError(error, [value]));
    return defaults;
  }
}

function published(exposureType: string, publicUrl: string | null) {
  return (exposureType === ApplicationExposureTypeEnum.PUBLIC || exposureType === ApplicationExposureTypeEnum.PUBLIC_WITH_ACCESS)
    && parseStoredList(publicUrl).some(Boolean);
}

@Injectable()
export class ServiceMonitorService {

  constructor(
    private readonly db: PrismaService,
    private readonly cloudflare: CloudflareService,
    private readonly setup: SetupService,
    private readonly notifications: GatewayNotificationService,
  ) {}

  private async account() {
    if (!await this.setup.isSetupComplete()) return null;
    const id = (await this.cloudflare.getConfiguredAccountId()).trim().toLowerCase();
    return /^[0-9a-f]{32}$/.test(id) ? id : null;
  }

  async settings(): Promise<ServiceAlertSettings> {
    const accountId = await this.account();
    if (!accountId) return defaults;
    const setting = await this.db.configuration.findUnique({ where: { id: `service-alerts:${accountId}` } });
    return readPreferences(setting?.value);
  }

  async save(value: unknown): Promise<ServiceAlertSettings> {
    const settings = preferences(value);
    if (!settings) throw new BadRequestException('Choose whether to monitor application origins and Cloudflare tunnels.');
    const accountId = await this.account();
    if (!accountId) throw new ServiceUnavailableException('Verify your Cloudflare account before enabling service alerts.');
    const id = `service-alerts:${accountId}`;
    await this.db.$transaction(async tx => {
      const current = await tx.configuration.findUnique({ where: { id } });
      const old = readPreferences(current?.value);
      if (current && old.applicationOrigins === settings.applicationOrigins && old.cloudflareTunnels === settings.cloudflareTunnels) return;
      const data = JSON.stringify({ ...settings, revision: randomUUID() });
      await tx.configuration.upsert({ where: { id }, update: { value: data }, create: { id, name: 'service_alerts', value: data } });
      const disabled: TargetKind[] = [];
      if (!settings.applicationOrigins) disabled.push('origin');
      if (!settings.cloudflareTunnels) disabled.push('tunnel');
      if (disabled.length) await tx.serviceMonitorState.deleteMany({ where: { accountId, kind: { in: disabled } } });
    });
    return settings;
  }

  async check(scheduledAt: Date) {
    const accountId = await this.account();
    if (!accountId) return;
    const id = `service-alerts:${accountId}`;
    const setting = await this.db.configuration.findUnique({ where: { id } });
    if (!setting) return;
    const settings = readPreferences(setting.value);
    if (!settings.applicationOrigins && !settings.cloudflareTunnels) return;
    const queue = await this.notifications.prepareServiceAlerts(accountId).catch((error): QueueAlert => {
      logServerError('ServiceMonitorService.check', error, { stage: 'read delivery settings' });
      return async () => {};
    });
    const slot = Math.floor(scheduledAt.getTime() / intervalMs);
    const store = (targets: Target[]) => this.record(accountId, setting.value, targets, slot, queue);
    if (settings.cloudflareTunnels) await this.tunnels(accountId, store)
      .catch(error => logServerError('ServiceMonitorService.tunnels', error, { provider: 'Cloudflare' }));
    if (settings.applicationOrigins) await this.origins(store)
      .catch(error => logServerError('ServiceMonitorService.origins', error));
  }

  private async origins(store: (targets: Target[]) => Promise<boolean>) {
    const apps = await this.db.application.findMany({
      where: { exposureType: { in: [ApplicationExposureTypeEnum.PUBLIC, ApplicationExposureTypeEnum.PUBLIC_WITH_ACCESS] }, publicUrl: { not: null } },
      select: { id: true, name: true, destinationUrl: true, exposureType: true, publicUrl: true },
    });
    const origins = apps.flatMap(app => {
      const url = monitoredOrigin(app.destinationUrl);
      return url && published(app.exposureType, app.publicUrl) ? [{ app, url }] : [];
    });
    for (let index = 0; index < origins.length; index += batchSize) {
      const targets = await Promise.all(origins.slice(index, index + batchSize).map(async ({ app, url }): Promise<Target> => ({
        id: app.id, name: app.name, kind: 'origin', fingerprint: originFingerprint(url), health: await checkOrigin(url),
      })));
      if (!await store(targets)) break;
    }
  }

  private async tunnels(accountId: string, store: (targets: Target[]) => Promise<boolean>) {
    const tunnels = (await this.cloudflare.getTunnelsForMonitoring(accountId)).filter(tunnel => !tunnel.deleted_at);
    for (let index = 0; index < tunnels.length; index += batchSize) {
      const targets = tunnels.slice(index, index + batchSize).map((tunnel): Target => ({
        id: tunnel.id, name: tunnel.name || tunnel.id, kind: 'tunnel', fingerprint: tunnel.id, health: tunnelSample(tunnel.status),
      }));
      if (!await store(targets)) break;
    }
  }

  private async record(accountId: string, revision: string, targets: Target[], slot: number, queue: QueueAlert) {
    if (accountId !== await this.account()) return false;
    return this.db.$transaction(async tx => {
      const setting = await tx.configuration.findUnique({ where: { id: `service-alerts:${accountId}` } });
      if (setting?.value !== revision) return false;
      for (const target of targets) {
        let logoUrl: string | null = null;
        if (target.kind === 'origin') {
          const current = await tx.application.findUnique({ where: { id: target.id } });
          const url = current && monitoredOrigin(current.destinationUrl);
          if (!current || !url || !published(current.exposureType, current.publicUrl) ||
              originFingerprint(url) !== target.fingerprint) continue;
          logoUrl = current.logoUrl;
        }
        const key = { accountId, kind: target.kind, targetId: target.id };
        const where = { accountId_kind_targetId: key };
        const saved = await tx.serviceMonitorState.findUnique({ where });
        if (saved && saved.lastSlot >= slot) continue;
        const previous = saved?.fingerprint === target.fingerprint ? saved : null;
        const state = { ...nextServiceSample(previous, target.health, slot), fingerprint: target.fingerprint };
        await tx.serviceMonitorState.upsert({ where, create: { ...key, ...state }, update: state });
        if (state.down === (previous?.down ?? false)) continue;

        const label = target.kind === 'origin' ? 'Application origin' : 'Cloudflare tunnel';
        const subject = `${label} ${state.down ? 'down' : 'recovered'}`;
        const name = target.name.replace(/[\r\n\u0000-\u001f]+/g, ' ').trim().slice(0, 160) || target.id;
        const checkedAt = new Date(slot * intervalMs).toISOString();
        const message = `${name} ${state.down ? 'failed three consecutive checks' : 'passed two consecutive checks'}. ${formatGatewayLogTime(checkedAt, true)}`;
        await tx.notification.create({ data: { title: subject, message, type: state.down ? 'error' : 'success' } });
        await queue(tx, `service:${target.kind}:${target.id}:${slot}`, subject, message, {
          kind: 'service', target: target.kind, name, checkedAt, recovered: !state.down, logoUrl: state.down ? logoUrl : null,
        });
      }
      return true;
    });
  }
}

function originFingerprint(url: URL) {
  return createHash('sha256').update(url.href).digest('hex');
}
