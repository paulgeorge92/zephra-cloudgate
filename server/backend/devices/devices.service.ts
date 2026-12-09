import { BadGatewayException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { CloudflareRequestError, CloudflareService } from '../cloudflare/cloudflare.service';
import type {
  CloudflareDevice, CloudflareDeviceAddress, CloudflareDeviceTelemetry, CloudflareResponse,
} from '../cloudflare/cloudflare.types';
import type {
  Device, DeviceDetail, DeviceHistory, DeviceHistoryPoint, DeviceInventoryResponse, DeviceNetworkAddress,
  DeviceProfileSummary, DeviceRegistration, DeviceSyntheticTest, DeviceTelemetry,
} from '../shared/types';

@Injectable()
export class DevicesService {
  constructor(private readonly cloudflare: CloudflareService) {}

  async findAll(search?: string, cursor?: string, tag?: string): Promise<DeviceInventoryResponse> {
    const response = await this.read(() => this.cloudflare.getDevices({ search, cursor, ...(tag && { tag }) }), 'device inventory');
    if (!Array.isArray(response.result)) throw new BadGatewayException('Cloudflare returned invalid device inventory.');
    const nextCursor = response.result_info?.cursor || undefined;
    if (nextCursor && nextCursor === cursor) throw new BadGatewayException('Cloudflare repeated the device inventory cursor.');
    const devices = new Map<string, Device>();
    for (const device of response.result) {
      if (!device.id || !(device.active_registrations > 0) || device.deleted_at) continue;
      const id = device.id.toLowerCase();
      const summary = deviceSummary(device);
      const previous = devices.get(id);
      const lastSeen = summary.last_seen_at ?? '';
      if (!previous || lastSeen > (previous.last_seen_at ?? '')) devices.set(id, summary);
    }
    return { success: true, result: [...devices.values()], nextCursor };
  }

  async findOne(id: string): Promise<DeviceDetail> {
    const { result } = await this.read(() => this.cloudflare.getPhysicalDevice(id), 'device inventory', true);
    if (result?.id?.toLowerCase() !== id) throw new BadGatewayException('Cloudflare did not return the requested device.');
    return {
      ...deviceSummary(result),
      created_at: result.created_at,
      updated_at: result.updated_at,
      public_ip: result.public_ip,
      hardware_id: result.hardware_id,
      serial_number: result.serial_number,
      multiuser: result.multiuser,
      tags: Object.fromEntries(Object.entries(result.tags ?? {}).filter(([, value]) => typeof value === 'string')),
    };
  }

  async getTelemetry(id: string): Promise<DeviceTelemetry | null> {
    const { result } = await this.read(() => this.cloudflare.getDeviceTelemetry(id), 'WARP telemetry');
    if (result === null || (result && Object.keys(result).length === 0)) return null;
    if (!result || (result.deviceId && result.deviceId.toLowerCase() !== id)) {
      throw new BadGatewayException('Cloudflare did not return telemetry for the requested device.');
    }
    const timestamp = observationTime(result.timestamp);
    if (!timestamp) throw new BadGatewayException('Cloudflare did not provide a valid telemetry timestamp.');
    if (Date.now() - Date.parse(timestamp) > 60 * 60 * 1000) return null;
    return telemetrySnapshot(result, timestamp);
  }

  async getRegistrations(id: string): Promise<DeviceRegistration[]> {
    const registrations = new Map<string, DeviceRegistration>();
    const cursors = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < 20; page += 1) {
      const response = await this.read(() => this.cloudflare.getDeviceRegistrations(id, cursor), 'device registrations');
      if (!Array.isArray(response.result)) throw new BadGatewayException('Cloudflare returned invalid device registrations.');
      for (const registration of response.result) {
        if (!registration.id || registration.device?.id?.toLowerCase() !== id) {
          throw new BadGatewayException('Cloudflare returned a registration for a different device.');
        }
        const { id: registrationId, created_at, last_seen_at, updated_at, revoked_at, deleted_at, registration_type, tunnel_type, virtual_ipv4, virtual_ipv6 } = registration;
        registrations.set(registrationId, {
          id: registrationId, status: deleted_at ? 'deleted' : revoked_at ? 'revoked' : 'active',
          profile: profileSummary(registration.policy), user: deviceUser(registration.user),
          client_version: registration.device.client_version,
          created_at, last_seen_at, updated_at, revoked_at, deleted_at, registration_type, tunnel_type, virtual_ipv4, virtual_ipv6,
        });
      }
      cursor = response.result_info?.cursor || undefined;
      if (!cursor) return [...registrations.values()];
      if (cursors.has(cursor)) break;
      cursors.add(cursor);
    }
    throw new BadGatewayException('Cloudflare did not return a complete registration history.');
  }

  async getHistory(id: string): Promise<DeviceHistory> {
    const end = Date.now();
    const from = new Date(end - 24 * 60 * 60 * 1000).toISOString();
    const to = new Date(end).toISOString();
    const { result } = await this.read(() => this.cloudflare.getDeviceHistory(id, from, to), 'connection history');
    if (result === undefined) throw new BadGatewayException('Cloudflare returned invalid connection history.');
    const points = new Map<string, DeviceHistoryPoint>();
    const slots = result?.over_time;
    const merge = <T>(series: { timestamp: string; value?: T | null }[] | undefined, fields: (value: T) => Partial<DeviceHistoryPoint>) => {
      if (!Array.isArray(series)) return;
      for (const slot of series) {
        const timestamp = observationTime(slot?.timestamp);
        if (!timestamp || slot.value == null) continue;
        points.set(timestamp, { timestamp, ...points.get(timestamp), ...fields(slot.value) });
      }
    };
    merge(slots?.status, status => ({ status }));
    merge(slots?.mode, mode => ({ mode }));
    merge(slots?.connection_type, connectionType => ({ connectionType }));
    merge(slots?.tunnel_type, tunnelType => ({ tunnelType }));
    merge(slots?.wifi_strength_dbm, wifiStrengthDbm => ({ wifiStrengthDbm }));
    merge(slots?.rtt, rtt => formatRtt(rtt));
    return { from, to, points: [...points.values()].sort((first, second) => second.timestamp.localeCompare(first.timestamp)) };
  }

  async getSyntheticTests(id: string): Promise<DeviceSyntheticTest[]> {
    const tests = new Map<string, DeviceSyntheticTest>();
    for (let page = 1; page <= 20; page += 1) {
      const response = await this.read(() => this.cloudflare.getDeviceSyntheticTests(id, page), 'synthetic test results');
      if (!Array.isArray(response.result?.tests)) throw new BadGatewayException('Cloudflare returned invalid synthetic test results.');
      for (const test of response.result.tests) {
        const latency = test.kind === 'http' ? test.httpResults?.resourceFetchTime : test.tracerouteResults?.roundTripTime;
        const latest = latency?.overTime?.values?.flatMap(value => {
          const timestamp = observationTime(value.timestamp);
          return timestamp && typeof value.avgMs === 'number' ? [{ timestamp, avgMs: value.avgMs }] : [];
        }).sort((first, second) => second.timestamp.localeCompare(first.timestamp))[0];
        if (!test.id || (test.kind !== 'http' && test.kind !== 'traceroute') || (!latest && latency?.avgMs == null)) continue;
        tests.set(test.id, {
          id: test.id, name: test.name, kind: test.kind, host: test.host, interval: test.interval, enabled: test.enabled,
          averageMs: latency?.avgMs, observedAt: latest?.timestamp, latestMs: latest?.avgMs,
        });
      }
      const info = response.result_info;
      if (info?.total_pages === undefined || page >= info.total_pages) return [...tests.values()];
    }
    throw new BadGatewayException('Cloudflare did not return complete synthetic test results.');
  }

  getPostureRules() {
    return this.cloudflare.getDevicePostureRules();
  }

  private async read<T>(request: () => Promise<CloudflareResponse<T>>, resource: string, physicalDevice = false) {
    try {
      const response = await request();
      if (response.success === true) return response;
    } catch (error) {
      if (error instanceof CloudflareRequestError) {
        if (error.status === 401 || error.status === 403) {
          throw new ForbiddenException(`Cloudflare did not grant access to ${resource}. Check the configured Cloudflare permissions.`);
        }
        if (physicalDevice && error.status === 404) throw new NotFoundException('This device was not found in the configured Cloudflare account.');
        if (error.status === 429) throw new BadGatewayException(`Cloudflare rate-limited ${resource}. Try again shortly.`, { cause: error });
      }
    }
    throw new BadGatewayException(`Cloudflare could not load ${resource}. Try again shortly.`);
  }
}

function deviceSummary(device: CloudflareDevice): Device {
  const { id, active_registrations, name, client_version, deleted_at, device_type, mac_address, manufacturer, model, os_version, os_version_extra } = device;
  return {
    id, active_registrations, name, client_version, deleted_at, device_type, mac_address, manufacturer, model, os_version, os_version_extra,
    last_seen_at: observationTime(device.last_seen_at) ?? null,
    user: deviceUser(device.last_seen_user),
    profile: profileSummary(device.last_seen_registration?.policy),
    ...(device.tags && { tags: Object.fromEntries(Object.entries(device.tags).filter(([, value]) => typeof value === 'string')) }),
  };
}

function profileSummary(profile?: DeviceProfileSummary | null): DeviceProfileSummary | undefined {
  if (!profile?.id) return undefined;
  const { id, name, default: isDefault, deleted, updated_at } = profile;
  return { id, name, default: isDefault, deleted, updated_at };
}

function deviceUser(user?: Device['user']): Device['user'] {
  if (!user) return undefined;
  const { id, name, email } = user;
  return { id, name, email };
}

function observationTime(value: unknown) {
  const time = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(time) ? new Date(time).toISOString() : undefined;
}

function addresses(...addresses: (CloudflareDeviceAddress | undefined)[]): DeviceNetworkAddress[] {
  return addresses.flatMap(entry => entry?.address ? [{
    address: entry.address, asn: entry.asn, organization: entry.aso,
    location: [entry.location?.city, entry.location?.state_iso, entry.location?.country_iso].filter(Boolean).join(', ') || undefined,
  }] : []);
}

function formatRtt(rtt: CloudflareDeviceTelemetry['rtt']) {
  const { upstream, downstream } = rtt?.rttUs ?? {};
  return {
    upstreamRttMs: typeof upstream === 'number' ? upstream / 1000 : undefined,
    downstreamRttMs: typeof downstream === 'number' ? downstream / 1000 : undefined,
  };
}

function telemetrySnapshot(sample: CloudflareDeviceTelemetry, timestamp: string): DeviceTelemetry {
  const {
    status, mode, colo, tunnelType, version, registrationId, deviceRegistration, connectionType, networkSsid, wifiStrengthDbm,
    handshakeLatencyMs, estimatedLossPct, alwaysOn, switchLocked, firewallEnabled, cpuPct, ramUsedPct, ramAvailableKb,
    diskUsagePct, diskReadBps, diskWriteBps, batteryPct, batteryCharging, batteryCycles, networkRcvdBps, networkSentBps,
    deviceIpv4, deviceIpv6, gatewayIpv4, gatewayIpv6, ispIpv4, ispIpv6, rtt,
  } = sample;
  return {
    timestamp, status, mode, colo, tunnelType, version, registrationId: registrationId || deviceRegistration,
    connectionType, networkSsid, wifiStrengthDbm, handshakeLatencyMs, estimatedLossPct, alwaysOn, switchLocked, firewallEnabled,
    cpuPct, ramUsedPct, ramAvailableKb, diskUsagePct, diskReadBps, diskWriteBps, batteryPct, batteryCharging, batteryCycles,
    networkRcvdBps, networkSentBps, ...formatRtt(rtt),
    deviceAddresses: addresses(deviceIpv4, deviceIpv6), gatewayAddresses: addresses(gatewayIpv4, gatewayIpv6), ispAddresses: addresses(ispIpv4, ispIpv6),
  };
}
