import { BadGatewayException, ConflictException, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma.service';
import { decrypt } from '../utils/crypto.util';
import { normalizeEmail, requireEmail } from '../users/identity.util';
import axios, { AxiosResponse } from 'axios';

import { CloudflareTunnelConfig, CloudflareAccessApplication, CloudflareMember, CloudflareResponse, CloudflareNetworkRoute, CloudflareAccountRole, CloudflareZone, CloudflareTunnelWithToken, CloudflareTunnel, CloudflareDevice, CloudflareTunnelConnectionDetail, CloudflareDNSRecord, CloudflareAccessPolicy, CloudflareContentCategory, CloudflareDevicePostureRule, CloudflareGatewayRule, CloudflareTrafficLog, CloudflareHTTPLog, CloudflareDNSLog, CloudflareNetworkLog, CloudflareR2ObjectStorage, CloudflareR2BucketDomain, CloudflareR2Object } from './cloudflare.types';
import { ApplicationExposureTypeEnum, FirewallAppType, ReusableList, ReusableListEntry, SetupVerificationResult } from '../shared/types';
import { findPublishedTunnelHostnames, findTunnelRoutes, projectApplications, reconcileApplications } from './application-import';
import type { CloudflareAccessApplicationWrite, CloudflareAccessGroup, CloudflareHostnameRoute, CloudflareVirtualNetwork } from './cloudflare.types';
import type { CreateReusableList, ReferencedResourceKind, ReusableListChange, ReusableListMetadata } from '../shared/types';
import type { CloudflareDeviceHistory, CloudflareDeviceRegistration, CloudflareDeviceTelemetry, CloudflareSyntheticTests } from './cloudflare.types';
import type { CloudflareDeviceDeploymentGroup, CloudflareDeviceDexTest, CloudflareDeviceSettingsProfile } from './cloudflare.types';
import type { DeviceProfileFallbackDomain, DeviceProfileType } from '../shared/types';
import { collectGatewayLogs, gatewayLogPages } from './gateway-log-pagination';

const CONFIG_KEYS = {
  CF_ACCOUNT_ID: 'cf_account_id',
  CF_EMAIL: 'cf_email',
  CF_GLOBAL_API_KEY: 'cf_global_api_key',
  CF_API_TOKEN: 'cf_api_token'
} as const;

type ConfigKey = (typeof CONFIG_KEYS)[keyof typeof CONFIG_KEYS];

export class CloudflareRequestError extends Error {
  constructor(message: string, readonly status?: number, readonly detail?: string, readonly networkCode?: string) {
    super(message);
  }
}

@Injectable()
export class CloudflareService {
  private readonly BASE_URL = 'https://api.cloudflare.com/client/v4';
  private legacyConfigChecked = false;

  constructor(private prisma: PrismaService) {}

  async getConfiguredAccountId() {
    const config = await this.getConfigEntries([CONFIG_KEYS.CF_ACCOUNT_ID]);
    return config[CONFIG_KEYS.CF_ACCOUNT_ID] || '';
  }

  //#region API Initiator and interceptor

  private async getClient() {
    const config = await this.getConfigEntries([CONFIG_KEYS.CF_ACCOUNT_ID, CONFIG_KEYS.CF_GLOBAL_API_KEY, CONFIG_KEYS.CF_EMAIL]);

    const accountId = config[CONFIG_KEYS.CF_ACCOUNT_ID] || '';
    //const token = config[CONFIG_KEYS.CF_API_TOKEN] ? decrypt(config[CONFIG_KEYS.CF_API_TOKEN] || '') : '';
    const apiKey = config[CONFIG_KEYS.CF_GLOBAL_API_KEY] ? decrypt(config[CONFIG_KEYS.CF_GLOBAL_API_KEY] || '') : '';
    const email = config[CONFIG_KEYS.CF_EMAIL] || '';

    if (!accountId) {
      throw new Error('Cloudflare account is not configured');
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json'
    };

    if (apiKey && email) {
      headers['X-Auth-Key'] = apiKey;
      headers['X-Auth-Email'] = email;
    } else {
      throw new Error('No valid Cloudflare credentials found');
    }

    return { accountId, email, headers };
  }

  private async getConfigEntries(keys: ConfigKey[]): Promise<Record<string, string | undefined>> {
    await this.ensureLegacyConfigMigrated();

    const rows = await this.prisma.configuration.findMany({
      where: { name: { in: keys as string[] } },
      orderBy: { id: 'asc' }
    });

    const map: Record<string, string | undefined> = {};
    for (const key of keys) {
      map[key] = undefined;
    }

    for (const row of rows) {
      if (map[row.name] === undefined) {
        map[row.name] = row.value;
      }
    }

    return map;
  }

  private async setConfigValue(name: ConfigKey, value: string): Promise<void> {
    const existing = await this.prisma.configuration.findMany({
      where: { name },
      select: { id: true },
      orderBy: { id: 'asc' }
    });

    if (existing.length === 0) {
      await this.prisma.configuration.create({ data: { name, value } });
      return;
    }

    await this.prisma.configuration.update({
      where: { id: existing[0].id },
      data: { value }
    });

    if (existing.length > 1) {
      await this.prisma.configuration.deleteMany({
        where: { id: { in: existing.slice(1).map((item) => item.id) } }
      });
    }
  }

  private async ensureLegacyConfigMigrated(): Promise<void> {
    if (this.legacyConfigChecked) return;
    this.legacyConfigChecked = true;

    const trackedKeys = Object.values(CONFIG_KEYS) as string[];
    const hasStoredConfig = await this.prisma.configuration.count({
      where: { name: { in: trackedKeys } }
    });
    if (hasStoredConfig > 0) return;

    const fs = await import('fs');
    const path = await import('path');
    const configPath = path.join(process.cwd(), 'config.json');
    if (!fs.existsSync(configPath)) return;

    const legacyConfig = JSON.parse(fs.readFileSync(configPath, 'utf-8')) as {
      cf_account_id?: string;
      cf_email?: string;
      cf_global_api_key?: string;
      cf_api_token?: string;
    };

    if (legacyConfig.cf_account_id) await this.setConfigValue(CONFIG_KEYS.CF_ACCOUNT_ID, legacyConfig.cf_account_id);
    if (legacyConfig.cf_email) await this.setConfigValue(CONFIG_KEYS.CF_EMAIL, legacyConfig.cf_email);
    if (legacyConfig.cf_global_api_key) await this.setConfigValue(CONFIG_KEYS.CF_GLOBAL_API_KEY, legacyConfig.cf_global_api_key);
    if (legacyConfig.cf_api_token) await this.setConfigValue(CONFIG_KEYS.CF_API_TOKEN, legacyConfig.cf_api_token);
  }

  private async apiRequest<T>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, data?: unknown, params?: unknown, client?: Awaited<ReturnType<CloudflareService['getClient']>>, acceptsUnwrappedResult = false): Promise<CloudflareResponse<T>> {
    const { headers } = client ?? await this.getClient();
    const url = `${this.BASE_URL}${path}`;

    try {
      const response: AxiosResponse<any> = await axios({ method, url, data, params, headers, timeout: client ? 15_000 : undefined });

      const cfData = response.data;
      // The DEX live endpoint documents a bare result and can also send the v4 envelope.
      if (acceptsUnwrappedResult && (cfData == null || response.status === 204 ||
        (typeof cfData === 'object' && !Array.isArray(cfData) && !('success' in cfData) && !('result' in cfData) && !('errors' in cfData)))) {
        return { result: (response.status === 204 ? null : cfData) as T, success: true, errors: [], messages: [] };
      }
      return {
        result: cfData.result as T,
        success: cfData.success,
        errors: cfData.errors || [],
        messages: cfData.messages || [],
        result_info: cfData.result_info
      };
    } catch (error: unknown) {
      if (!axios.isAxiosError(error)) throw error;
      const data = error.response?.data;
      const detail = this.providerErrorDetail(data, [headers['X-Auth-Key'], headers['X-Auth-Email']]);
      const networkCode = typeof error.code === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(error.code) ? error.code : undefined;
      throw new CloudflareRequestError(detail || error.message || 'Cloudflare API request failed', error.response?.status, detail, networkCode);
    }
  }

  //#endregion

  //#region Helper Functions
  private handleError(method: string, e: Error) {
    console.error(`Cloudflare API Error [${method}]:`, {
      message: e.message,
      name: e.name,
      stack: e.stack,
      status: (e as any).status,
      error: (e as any).error
    });
    throw e;
  }

  //#endregion

  //#region Member API Requests

  async getAccountMembers(page?: number, per_page?: number): Promise<CloudflareResponse<CloudflareMember[]>> {
    const { accountId } = await this.getClient();
    return this.apiRequest<CloudflareMember[]>('GET', `/accounts/${accountId}/members`, null, {
      page: page || 1, per_page: Math.min(50, Math.max(5, Number(per_page) || 50)),
    });
  }

  async addAccountMember(name: string, email: string, roles: string[]): Promise<CloudflareResponse<CloudflareMember>> {
    const { accountId } = await this.getClient();
    return this.apiRequest('POST', `/accounts/${accountId}/members`, { email, roles });
  }

  async addAccountMemberByRole(name: string, email: string, roleName: 'ADMIN' | 'MEMBER') {
    const { accountId } = await this.getClient();
    try {
      const allRoles = await this.getAccountRoles();
      if (!allRoles) throw new Error('Could not fetch Cloudflare roles');

      const roleNamesToFind = roleName === 'ADMIN' ? ['Super Administrator - All Privileges'] : ['Minimal Account Access', 'Cloudflare Zero Trust Read Only'];

      const targetRoleIds = allRoles.filter((r: any) => roleNamesToFind.includes(r.name)).map((r: any) => r.id);

      if (targetRoleIds.length === 0) {
        throw new Error(`Could not find matching Cloudflare roles for ${roleName}`);
      }

      const res = await this.apiRequest<any>('POST', `/accounts/${accountId}/members`, { email, roles: targetRoleIds });
      return { ...res, id: res.result?.id };
    } catch (e: unknown) {
      this.handleError('addAccountMemberByRole', e as Error);
    }
  }

  async getAccountRoles(per_page?: number, pageNumber?: number): Promise<CloudflareAccountRole[] | undefined> {
    const { accountId } = await this.getClient();
    try {
      const rolesRes = await this.apiRequest<CloudflareAccountRole[]>('GET', `/accounts/${accountId}/roles`, null, { per_page: per_page || 5000, page: pageNumber || 1 });

      let roles = rolesRes.result || [];
      const info = rolesRes.result_info;

      if (!pageNumber && info && info.total_pages > 1) {
        for (let p = 2; p <= info.total_pages; p++) {
          const paginated = await this.apiRequest<CloudflareAccountRole[]>('GET', `/accounts/${accountId}/roles`, null, { per_page: 100, page: p });
          roles = roles.concat(paginated.result || []);
        }
      }
      return roles;
    } catch (e: unknown) {
      this.handleError('getAccountRoles', e as Error);
      return undefined;
    }
  }

  async createUserDeletionClient() {
    const client = await this.getClient();
    const account = `/accounts/${encodeURIComponent(client.accountId)}`;
    const get = <T>(resource: string, params?: object) => this.apiRequest<T>('GET', account + resource, undefined, params, client);
    const policyPath = (appId?: string) => appId
      ? `/access/apps/${encodeURIComponent(appId)}/policies` : '/access/policies';

    return {
      accountId: client.accountId,
      accountEmail: client.email,
      members: (page: number, per_page: number) => get<CloudflareMember[]>('/members', { page, per_page }),
      member: (id: string) => get<CloudflareMember>(`/members/${encodeURIComponent(id)}`),
      apps: (page: number, per_page: number) => get<CloudflareAccessApplication[]>('/access/apps', { page, per_page }),
      policies: (page: number, per_page: number, appId?: string) => get<CloudflareAccessPolicy[]>(policyPath(appId), { page, per_page }),
      policy: (id: string, appId?: string) => get<CloudflareAccessPolicy>(`${policyPath(appId)}/${encodeURIComponent(id)}`),
      lists: () => get<ReusableList[]>('/gateway/lists'),
      listItems: (id: string, page: number, per_page: number) => get<ReusableListEntry[]>(`/gateway/lists/${encodeURIComponent(id)}/items`, { page, per_page }),
      rules: () => get<CloudflareGatewayRule[]>('/gateway/rules'),
      updatePolicy: (id: string, data: Partial<CloudflareAccessPolicy>, appId?: string) => this.apiRequest<CloudflareAccessPolicy>('PUT',
        `${account}${policyPath(appId)}/${encodeURIComponent(id)}`, data, undefined, client),
      removeListValues: (id: string, remove: string[]) => this.apiRequest<ReusableList>('PATCH',
        `${account}/gateway/lists/${encodeURIComponent(id)}`, { remove }, undefined, client),
      deleteMember: (id: string) => this.apiRequest<unknown>('DELETE', `${account}/members/${encodeURIComponent(id)}`, undefined, undefined, client),
    };
  }

  async createReferenceDeletionClient() {
    const client = await this.getClient();
    const account = `/accounts/${encodeURIComponent(client.accountId)}`;
    const scope = (zoneId?: string) => zoneId ? `/zones/${encodeURIComponent(zoneId)}` : account;
    const get = <T>(path: string, params?: object) => this.apiRequest<T>('GET', path, undefined, params, client);
    const paged = <T extends { id?: string }>(path: string, name: string) =>
      this.getAllRecords((page, per_page) => get<T[]>(path, { page, per_page }), name);
    const resourcePath = (kind: ReferencedResourceKind, id: string) =>
      `${account}${kind === 'policy' ? '/access/policies' : '/gateway/lists'}/${encodeURIComponent(id)}`;

    return {
      accountId: client.accountId,
      resource: (kind: ReferencedResourceKind, id: string) => get<CloudflareAccessPolicy | ReusableList>(resourcePath(kind, id)),
      zones: () => this.getAllRecords((page, per_page) => get<CloudflareZone[]>('/zones', {
        'account.id': client.accountId, page, per_page,
      }), 'DNS zone', 50),
      applications: (zoneId?: string) => paged<CloudflareAccessApplication>(`${scope(zoneId)}/access/apps`, 'Access application'),
      policies: () => paged<CloudflareAccessPolicy>(`${account}/access/policies`, 'Access policy'),
      applicationPolicies: (appId: string, zoneId?: string) => paged<CloudflareAccessPolicy>(
        `${scope(zoneId)}/access/apps/${encodeURIComponent(appId)}/policies`, 'application policy',
      ),
      groups: (zoneId?: string) => paged<CloudflareAccessGroup>(`${scope(zoneId)}/access/groups`, 'Access group'),
      postureRules: () => paged<CloudflareDevicePostureRule>(`${account}/devices/posture`, 'device posture rule'),
      accessOrganization: () => get<{ name?: string; mfa_config?: { required_aaguids?: string | null } }>(`${account}/access/organizations`),
      gatewayRules: () => get<CloudflareGatewayRule[]>(`${account}/gateway/rules`),
      remove: (kind: ReferencedResourceKind, id: string) => this.apiRequest<unknown>('DELETE', resourcePath(kind, id), undefined, undefined, client),
    };
  }

  async updateAccountMemberRoleByEmail(email: string, roleName: 'ADMIN' | 'MEMBER', cloudflareId?: string) {
    const { accountId } = await this.getClient();
    try {
      let memberId = cloudflareId;

      if (!memberId) {
        const membersRes = await this.getAccountMembers(1, 100);
        const member = membersRes.result?.find(m => normalizeEmail(m.user?.email || m.email || '') === normalizeEmail(email));
        if (!member) {
          console.warn(`Member with email ${email} not found in Cloudflare`);
          return;
        }
        memberId = member.id;
      }

      const allRoles = await this.getAccountRoles();
      if (!allRoles) throw new Error('Could not fetch Cloudflare roles');

      const roleNamesToFind = roleName === 'ADMIN' ? ['Super Administrator - All Privileges'] : ['Minimal Account Access', 'Cloudflare Zero Trust Read Only'];

      const targetRoleIds = allRoles.filter((r: any) => roleNamesToFind.includes(r.name)).map((r: any) => r.id);

      if (targetRoleIds.length === 0) {
        throw new Error(`Could not find matching Cloudflare roles for ${roleName}`);
      }

      return this.apiRequest('PUT', `/accounts/${accountId}/members/${memberId}`, { roles: targetRoleIds });
    } catch (e: unknown) {
      this.handleError('updateAccountMemberRoleByEmail', e as Error);
    }
  }

  //#endregion

  //#region Tunnel API Requests

  async getTunnels(page?: number, per_page?: number): Promise<CloudflareResponse<CloudflareTunnel[]>> {
    const { accountId } = await this.getClient();
    return this.apiRequest<CloudflareTunnel[]>('GET', `/accounts/${accountId}/cfd_tunnel`, null, { page: page || 1, per_page: per_page || 5000 });
  }

  async getTunnel(id: string): Promise<CloudflareResponse<CloudflareTunnel>> {
    const { accountId } = await this.getClient();
    return this.apiRequest<CloudflareTunnel>('GET', `/accounts/${accountId}/cfd_tunnel/${encodeURIComponent(id)}`);
  }

  async getTunnelsForMonitoring(accountId: string) {
    const client = await this.getClient();
    if (client.accountId.trim().toLowerCase() !== accountId) throw new Error('Cloudflare account changed.');
    return this.getAllRecords((page, per_page) => this.apiRequest<CloudflareTunnel[]>(
      'GET', `/accounts/${accountId}/cfd_tunnel`, undefined, { page, per_page, is_deleted: false }, client,
    ), 'tunnel');
  }

  async createTunnel(name: string): Promise<CloudflareTunnelWithToken | undefined> {
    const { accountId } = await this.getClient();
    try {
      const tunnelRes = await this.apiRequest<CloudflareTunnel>('POST', `/accounts/${accountId}/cfd_tunnel`, { name, config_src: 'cloudflare' });

      const tunnel = tunnelRes.result;
      if (!tunnel) throw new Error('Failed to create tunnel');

      const tokenRes = await this.apiRequest<string>('GET', `/accounts/${accountId}/cfd_tunnel/${tunnel.id}/token`);

      return { ...tunnel, token: tokenRes.result || '' };
    } catch (e: unknown) {
      this.handleError('createTunnel', e as Error);
    }
  }

  async updateTunnel(tunnelId: string, name: string): Promise<CloudflareResponse<CloudflareTunnel>> {
    const { accountId } = await this.getClient();
    return this.apiRequest<CloudflareTunnel>('PATCH', `/accounts/${accountId}/cfd_tunnel/${tunnelId}`, { name });
  }

  async deleteTunnel(tunnelId: string): Promise<CloudflareResponse<CloudflareTunnel>> {
    const { accountId } = await this.getClient();
    return this.apiRequest<CloudflareTunnel>('DELETE', `/accounts/${accountId}/cfd_tunnel/${tunnelId}`);
  }

  async getTunnelConnections(tunnelId: string): Promise<CloudflareResponse<CloudflareTunnelConnectionDetail[]>> {
    const { accountId } = await this.getClient();
    return this.apiRequest('GET', `/accounts/${accountId}/cfd_tunnel/${tunnelId}/connections`);
  }

  async getTunnelConfig(tunnelId: string): Promise<CloudflareResponse<CloudflareTunnelConfig>> {
    const { accountId } = await this.getClient();
    try {
      return await this.apiRequest<CloudflareTunnelConfig>('GET', `/accounts/${accountId}/cfd_tunnel/${tunnelId}/configurations`);
    } catch (e: unknown) {
      console.warn(`Could not fetch config for tunnel ${tunnelId}:`, (e as Error).message);
      return {
        result: {} as CloudflareTunnelConfig,
        success: false,
        errors: [{ code: 0, message: (e as Error).message }],
        messages: []
      };
    }
  }

  async updateTunnelConfig(tunnelId: string, config: any): Promise<CloudflareResponse<CloudflareTunnelConfig>> {
    const { accountId } = await this.getClient();
    return this.apiRequest<CloudflareTunnelConfig>('PUT', `/accounts/${accountId}/cfd_tunnel/${tunnelId}/configurations`, { config });
  }

  async getTunnelToken(tunnelId: string): Promise<CloudflareResponse<string>> {
    const { accountId } = await this.getClient();
    return this.apiRequest<string>('GET', `/accounts/${accountId}/cfd_tunnel/${tunnelId}/token`);
  }

  async getPrivateNetworks(): Promise<CloudflareResponse<CloudflareNetworkRoute[]>> {
    const { accountId } = await this.getClient();
    return this.apiRequest<CloudflareNetworkRoute[]>('GET', `/accounts/${accountId}/teamnet/routes`);
  }

  async getAllPrivateNetworks(): Promise<CloudflareNetworkRoute[]> {
    const client = await this.getClient();
    return this.getAllRecords((page, per_page) => this.apiRequest<CloudflareNetworkRoute[]>(
      'GET', `/accounts/${client.accountId}/teamnet/routes`, undefined, { page, per_page, is_deleted: false }, client,
    ), 'private IP route');
  }

  async getPrivateNetworkByIp(ip: string): Promise<CloudflareNetworkRoute | null> {
    const client = await this.getClient();
    try {
      const { success, result } = await this.apiRequest<CloudflareNetworkRoute>(
        'GET', `/accounts/${client.accountId}/teamnet/routes/ip/${encodeURIComponent(ip)}`, undefined, undefined, client,
      );
      if (!success) throw new Error('Cloudflare rejected the route lookup.');
      return result ?? null;
    } catch (error) {
      if (error instanceof CloudflareRequestError && error.status === 404) return null;
      throw error;
    }
  }

  async getDefaultPrivateNetworkId(): Promise<string> {
    const client = await this.getClient();
    const { success, result } = await this.apiRequest<{ id: string; is_default: boolean }[]>(
      'GET', `/accounts/${client.accountId}/teamnet/virtual_networks`, undefined, { is_default: true }, client,
    );
    if (!success || !Array.isArray(result) || result.length !== 1 || !result[0]?.id) {
      throw new Error('Cloudflare did not return a unique default virtual network.');
    }
    return result[0].id;
  }

  async getAllVirtualNetworks(): Promise<CloudflareVirtualNetwork[]> {
    const client = await this.getClient();
    return this.getAllRecords((page, per_page) => this.apiRequest<CloudflareVirtualNetwork[]>(
      'GET', `/accounts/${client.accountId}/teamnet/virtual_networks`, undefined, { page, per_page }, client,
    ), 'virtual network');
  }

  async getAllPrivateHostnameRoutes(): Promise<CloudflareHostnameRoute[]> {
    const client = await this.getClient();
    return this.getAllRecords((page, per_page) => this.apiRequest<CloudflareHostnameRoute[]>(
      'GET', `/accounts/${client.accountId}/zerotrust/routes/hostname`, undefined, { page, per_page, is_deleted: false }, client,
    ), 'private hostname route');
  }

  async createPrivateHostnameRoute(hostname: string, tunnelId: string): Promise<CloudflareResponse<CloudflareHostnameRoute>> {
    const client = await this.getClient();
    return this.apiRequest('POST', `/accounts/${client.accountId}/zerotrust/routes/hostname`, {
      hostname, tunnel_id: tunnelId,
    }, undefined, client);
  }

  async deletePrivateHostnameRoute(id: string): Promise<CloudflareResponse<CloudflareHostnameRoute>> {
    const client = await this.getClient();
    return this.apiRequest('DELETE', `/accounts/${client.accountId}/zerotrust/routes/hostname/${encodeURIComponent(id)}`, undefined, undefined, client);
  }

  async createPrivateNetwork(cidr: string, tunnelId: string): Promise<CloudflareResponse<CloudflareNetworkRoute>> {
    const { accountId } = await this.getClient();
    return this.apiRequest<CloudflareNetworkRoute>('POST', `/accounts/${accountId}/teamnet/routes`, {
      network: cidr,
      tunnel_id: tunnelId
    });
  }

  async deletePrivateNetwork(routeId: string): Promise<CloudflareResponse<CloudflareNetworkRoute>> {
    const { accountId } = await this.getClient();
    return this.apiRequest<CloudflareNetworkRoute>('DELETE', `/accounts/${accountId}/teamnet/routes/${routeId}`);
  }

  //#endregion

  //#region Domain API Requests

  async getZones(accountOnly = false): Promise<CloudflareResponse<CloudflareZone[]>> {
    try {
      if (accountOnly) {
        const client = await this.getClient();
        const zones = await this.getAllRecords((page, per_page) => this.apiRequest<CloudflareZone[]>(
          'GET', '/zones', null, { page, per_page, 'account.id': client.accountId }, client,
        ), 'DNS zone', 50);
        return { success: true, result: zones.filter(zone => zone.account?.id === client.accountId), errors: [], messages: [] };
      }
      const response = await this.apiRequest<CloudflareZone[]>('GET', '/zones', null, { per_page: 50 });
      let zones = response.result || [];
      const info = response.result_info;

      if (info && info.total_pages > 1) {
        for (let p = 2; p <= info.total_pages; p++) {
          const paginated = await this.apiRequest<CloudflareZone[]>('GET', '/zones', null, { per_page: 50, page: p });
          if (!paginated.success) return paginated;
          zones = zones.concat(paginated.result || []);
        }
      }

      return { ...response, result: zones };
    } catch (e: unknown) {
      this.handleError('getZones', e as Error);
      return {
        result: [],
        success: false,
        errors: [{ code: 500, message: (e as Error).message }],
        messages: []
      };
    }
  }

  async getDnsRecords(zoneId: string, name?: string, page?: number, per_page = 5000): Promise<CloudflareResponse<CloudflareDNSRecord[]>> {
    const params: { page?: number; per_page: number; name?: string } = { page, per_page };
    if (name) {
      params.name = name;
    }
    return this.apiRequest<CloudflareDNSRecord[]>('GET', `/zones/${zoneId}/dns_records`, null, params);
  }

  async getAllDnsRecords(zoneId: string): Promise<CloudflareDNSRecord[]> {
    return this.getAllRecords((page, size) => this.getDnsRecords(zoneId, undefined, page, size), 'DNS record');
  }

  async createDnsRecord(zoneId: string, data: any): Promise<CloudflareResponse<CloudflareDNSRecord>> {
    return this.apiRequest<CloudflareDNSRecord>('POST', `/zones/${zoneId}/dns_records`, data);
  }

  async deleteDnsRecord(zoneId: string, recordId: string): Promise<CloudflareResponse<{ id: string }>> {
    return this.apiRequest('DELETE', `/zones/${zoneId}/dns_records/${recordId}`);
  }

  async updateDnsRecord(zoneId: string, recordId: string, data: Partial<CloudflareDNSRecord>): Promise<CloudflareResponse<CloudflareDNSRecord>> {
    return this.apiRequest('PATCH', `/zones/${encodeURIComponent(zoneId)}/dns_records/${encodeURIComponent(recordId)}`, data);
  }

  //#endregion

  //#region Application and Access API Requests

  async getAccessApps(page = 1, per_page = 100): Promise<CloudflareResponse<CloudflareAccessApplication[]>> {
    const client = await this.getClient();
    return this.apiRequest<CloudflareAccessApplication[]>('GET', `/accounts/${client.accountId}/access/apps`, null, { page, per_page }, client);
  }

  async getAllAccessApps(): Promise<(CloudflareAccessApplication & { id: string })[]> {
    return this.getAllRecords((page, size) => this.getAccessApps(page, size), 'Access application');
  }

  async getAllZoneAccessApps(zoneId: string): Promise<(CloudflareAccessApplication & { id: string })[]> {
    const client = await this.getClient();
    return this.getAllRecords((page, per_page) => this.apiRequest<CloudflareAccessApplication[]>(
      'GET', `/zones/${encodeURIComponent(zoneId)}/access/apps`, null, { page, per_page }, client,
    ), 'zone Access application');
  }

  async getAllAccessPolicies(): Promise<CloudflareAccessPolicy[]> {
    return this.getAllRecords((page, size) => this.getAccessPolicies(page, size), 'Access policy');
  }

  async getAllAccessIdentityProviders(): Promise<{ id: string; name: string; type: string }[]> {
    const client = await this.getClient();
    const records = await this.getAllRecords((page, per_page) => this.apiRequest<{ id: string; name: string; type: string }[]>(
      'GET', `/accounts/${client.accountId}/access/identity_providers`, undefined, { page, per_page }, client,
    ), 'Access identity provider');
    return records.map(({ id, name, type }) => ({ id, name, type }));
  }

  async getAllAccessServiceTokens() {
    const client = await this.getClient();
    const records = await this.getAllRecords((page, per_page) => this.apiRequest<{ id: string; name: string }[]>(
      'GET', `/accounts/${client.accountId}/access/service_tokens`, undefined, { page, per_page }, client,
    ), 'Access service token');
    return records.map(({ id, name }) => ({ id, name }));
  }

  private async getAllRecords<T extends { id?: string }>(read: (page: number, size: number) => Promise<CloudflareResponse<T[]>>, resource: string, pageSize = 100): Promise<(T & { id: string })[]> {
    const records: (T & { id: string })[] = [];
    const ids = new Set<string>();
    let expectedCount: number | undefined;
    let expectedPages: number | undefined;
    for (let page = 1; page <= 1000; page++) {
      const { success, result, result_info: info } = await read(page, pageSize);
      if (!success || !Array.isArray(result) || (info?.page !== undefined && info.page !== page) ||
          (info?.total_count !== undefined && expectedCount !== undefined && info.total_count !== expectedCount) ||
          (info?.total_pages !== undefined && expectedPages !== undefined && info.total_pages !== expectedPages)) {
        throw new Error(`Cloudflare returned an incomplete ${resource} list.`);
      }
      expectedCount ??= info?.total_count;
      expectedPages ??= info?.total_pages;
      for (const record of result) {
        if (!record.id || ids.has(record.id)) throw new Error(`Cloudflare returned a missing or repeated ${resource} ID.`);
        ids.add(record.id);
        records.push({ ...record, id: record.id });
      }
      const done = expectedPages !== undefined ? page >= expectedPages : expectedCount !== undefined
        ? records.length >= expectedCount : result.length < (info?.per_page || pageSize);
      if (done) {
        if (expectedCount !== undefined && records.length !== expectedCount) throw new Error(`Cloudflare returned an incomplete ${resource} list.`);
        return records;
      }
      if (!result.length) throw new Error(`Cloudflare returned an incomplete ${resource} list.`);
    }
    throw new Error(`Cloudflare ${resource} pagination did not finish.`);
  }

  private accessAppsPath(accountId: string, zoneId?: string) {
    return zoneId ? `/zones/${encodeURIComponent(zoneId)}/access/apps` : `/accounts/${accountId}/access/apps`;
  }

  async getAccessApp(id: string, zoneId?: string): Promise<CloudflareResponse<CloudflareAccessApplication>> {
    const client = await this.getClient();
    return this.apiRequest<CloudflareAccessApplication>('GET', `${this.accessAppsPath(client.accountId, zoneId)}/${encodeURIComponent(id)}`, undefined, undefined, client);
  }

  async createAccessApp(data: CloudflareAccessApplicationWrite, zoneId?: string): Promise<CloudflareResponse<CloudflareAccessApplication>> {
    const client = await this.getClient().catch(() => {
      throw new BadGatewayException('CloudGate could not load the Cloudflare credentials for Access application creation.');
    });
    let response: CloudflareResponse<CloudflareAccessApplication>;
    try {
      response = await this.apiRequest<CloudflareAccessApplication>('POST', this.accessAppsPath(client.accountId, zoneId), data, undefined, client);
    } catch (error) {
      if (error instanceof CloudflareRequestError) {
        const reason = error.status
          ? `Cloudflare returned HTTP ${error.status}. ${error.detail || 'It returned no error details.'}`
          : `Could not reach the Cloudflare API${error.networkCode ? ` (${error.networkCode})` : ''}.`;
        throw new BadGatewayException(`Access application creation failed. ${reason}`);
      }
      throw new BadGatewayException('CloudGate could not send the Access application creation request.');
    }
    if (!response.success) {
      const detail = this.providerErrorDetail(response, [client.headers['X-Auth-Key'], client.headers['X-Auth-Email']]);
      throw new BadGatewayException(`Cloudflare rejected Access application creation. ${detail || 'It returned no error details.'}`);
    }
    return response;
  }

  async updateAccessApp(appId: string, data: CloudflareAccessApplicationWrite, zoneId?: string): Promise<CloudflareResponse<CloudflareAccessApplication>> {
    const client = await this.getClient();
    return this.apiRequest<CloudflareAccessApplication>('PUT', `${this.accessAppsPath(client.accountId, zoneId)}/${encodeURIComponent(appId)}`, data, undefined, client);
  }

  async deleteAccessApp(appId: string, zoneId?: string): Promise<CloudflareResponse<null>> {
    const client = await this.getClient();
    return this.apiRequest('DELETE', `${this.accessAppsPath(client.accountId, zoneId)}/${encodeURIComponent(appId)}`, undefined, undefined, client);
  }

  async getAccessPolicies(page?: number, per_page?: number): Promise<CloudflareResponse<CloudflareAccessPolicy[]>> {
    const client = await this.getClient();
    return this.apiRequest<CloudflareAccessPolicy[]>('GET', `/accounts/${client.accountId}/access/policies`, undefined, {
      page: Math.max(1, Number(page) || 1), per_page: Math.min(1000, Math.max(1, Number(per_page) || 100)),
    }, client);
  }

  async getAccessPolicy(policyId: string): Promise<CloudflareResponse<CloudflareAccessPolicy>> {
    const client = await this.getClient();
    const res = await this.apiRequest<CloudflareAccessPolicy>('GET', `/accounts/${client.accountId}/access/policies/${encodeURIComponent(policyId)}`, undefined, undefined, client);
    if (res.result) res.result = { ...res.result, account_id: client.accountId };
    return { ...res };
  }

  async getAccessApplicationPolicies(appId: string): Promise<CloudflareAccessPolicy[]> {
    const client = await this.getClient();
    return this.getAllRecords((page, per_page) => this.apiRequest<CloudflareAccessPolicy[]>(
      'GET', `/accounts/${client.accountId}/access/apps/${encodeURIComponent(appId)}/policies`, undefined, { page, per_page }, client,
    ), 'application policy');
  }

  async updateAccessPolicy(policyId: string, data: Partial<CloudflareAccessPolicy>): Promise<CloudflareResponse<CloudflareAccessPolicy>> {
    const client = await this.getClient();
    return this.apiRequest('PUT', `/accounts/${client.accountId}/access/policies/${encodeURIComponent(policyId)}`, data, undefined, client);
  }

  async createAccessPolicy(data: Partial<CloudflareAccessPolicy>): Promise<CloudflareResponse<CloudflareAccessPolicy>> {
    const { accountId } = await this.getClient();
    return this.apiRequest<CloudflareAccessPolicy>('POST', `/accounts/${accountId}/access/policies`, data);
  }

  async getAccessGroups(): Promise<CloudflareResponse<any[]>> {
    const { accountId } = await this.getClient();
    return this.apiRequest('GET', `/accounts/${accountId}/access/groups`);
  }

  async getAccessGrantGroup(id: string) {
    const client = await this.getClient();
    const { success, result } = await this.apiRequest<Pick<CloudflareAccessPolicy, 'id' | 'include' | 'require' | 'exclude'>>(
      'GET', `/accounts/${client.accountId}/access/groups/${encodeURIComponent(id)}`, undefined, undefined, client,
    );
    if (!success || result?.id !== id || !Array.isArray(result.include)) throw new Error('Cloudflare returned an incomplete Access group.');
    return result;
  }

  async getAccessGrantEmailList(id: string) {
    const client = await this.getClient();
    const path = `/accounts/${client.accountId}/gateway/lists/${encodeURIComponent(id)}`;
    const { success, result: list } = await this.apiRequest<ReusableList & { item_count?: number }>('GET', path, undefined, undefined, client);
    if (!success || list?.id !== id || list.type !== 'EMAIL') throw new Error('Cloudflare returned an invalid email list.');
    const records = await this.getAllRecords(async (page, per_page) => {
      const response = await this.apiRequest<ReusableListEntry[]>('GET', path + '/items', undefined, { page, per_page }, client);
      return { ...response, result: response.result?.map(item => ({ id: item.value, value: item.value })) };
    }, 'email list item');
    const expected = list.item_count ?? list.count;
    if (expected !== undefined && records.length !== expected) throw new Error('Cloudflare returned an incomplete email list.');
    return records.map(item => item.value);
  }

  //#endregion

  //#region Device API Requests
  async createDeviceProfileClient() {
    const client = await this.getClient();
    const account = `/accounts/${client.accountId}`;
    const profilePath = (id: string) => `${account}/devices/policy${id === 'default' ? '' : '/' + encodeURIComponent(id)}`;
    const physicalPath = (id: string) => `${account}/devices/physical-devices/${encodeURIComponent(id)}`;
    const registrationPath = `${account}/devices/registrations`;
    const get = <T>(path: string, params?: object) => this.apiRequest<T>('GET', path, undefined, params, client);
    return {
      accountId: client.accountId,
      physicalDevice: (id: string) => get<CloudflareDevice>(physicalPath(id), { include: 'last_seen_registration.policy' }),
      deletePhysicalDevice: (id: string) => this.apiRequest<unknown>('DELETE', physicalPath(id), undefined, undefined, client),
      revokePhysicalDevice: (id: string) => this.apiRequest<unknown>('POST', `${physicalPath(id)}/revoke`, undefined, undefined, client),
      deviceRegistrations: (id: string, cursor?: string) => get<CloudflareDeviceRegistration[]>(registrationPath, {
        'device.id': id, status: 'all', sort_by: 'id', sort_order: 'asc', per_page: 100, cursor,
      }),
      updateTags: (id: string, tags: Record<string, string>) => this.apiRequest<CloudflareDevice>('PATCH', physicalPath(id), { tags }, undefined, client),
      taggedDevices: (tag: string, cursor?: string) => get<CloudflareDevice[]>(`${account}/devices/physical-devices`, {
        tag, cursor, per_page: 100, active_registrations: 'include',
      }),
      activeRegistrations: (id: string, type: DeviceProfileType, cursor?: string) => get<CloudflareDeviceRegistration[]>(registrationPath, {
        'device.id': id, registration_type: type, status: 'active', per_page: 100, cursor,
      }),
      registration: (id: string) => get<CloudflareDeviceRegistration>(`${registrationPath}/${encodeURIComponent(id)}`),
      revokeRegistration: (id: string) => this.apiRequest<unknown>('POST', `${registrationPath}/revoke`, undefined, { id }, client),
      list: (type: DeviceProfileType) => get<CloudflareDeviceSettingsProfile[] | null | undefined>(`${account}/devices/policies`, { profile_type: type }),
      get: (id: string) => get<CloudflareDeviceSettingsProfile>(profilePath(id)),
      create: (settings: CloudflareDeviceSettingsProfile) => this.apiRequest<CloudflareDeviceSettingsProfile>('POST', profilePath('default'), settings, undefined, client),
      update: (id: string, settings: CloudflareDeviceSettingsProfile) => this.apiRequest<CloudflareDeviceSettingsProfile>('PATCH', profilePath(id), settings, undefined, client),
      remove: (id: string) => this.apiRequest<unknown>('DELETE', profilePath(id), undefined, undefined, client),
      fallback: (id: string) => get<DeviceProfileFallbackDomain[]>(`${profilePath(id)}/fallback_domains`),
      updateFallback: (id: string, domains: DeviceProfileFallbackDomain[]) => this.apiRequest<DeviceProfileFallbackDomain[]>('PUT', `${profilePath(id)}/fallback_domains`, domains, undefined, client),
      registrations: (id: string, cursor?: string) => get<CloudflareDeviceRegistration[]>(`${account}/devices/registrations`, {
        'policy.id': id, status: 'active', include: 'policy', per_page: 100, cursor,
      }),
      deploymentGroups: () => this.getAllRecords((page, per_page) => get<CloudflareDeviceDeploymentGroup[]>(`${account}/devices/deployment-groups`, { page, per_page }), 'device deployment group'),
      dexTests: () => this.getAllRecords(async (page, per_page) => {
        const response = await get<CloudflareDeviceDexTest[]>(`${account}/dex/devices/dex_tests`, { page, per_page });
        if (!Array.isArray(response.result)) throw new Error('Cloudflare returned invalid DEX test data.');
        return { ...response, result: response.result.map(test => ({ ...test, id: test.test_id })) };
      }, 'DEX test', 50),
    };
  }

  private async readDeviceData<T>(path: string, params?: object, acceptsUnwrappedResult = false) {
    const client = await this.getClient();
    return this.apiRequest<T>('GET', `/accounts/${client.accountId}${path}`, undefined, params, client, acceptsUnwrappedResult);
  }

  getDevices(query?: { search?: string; cursor?: string; tag?: string }) {
    return this.readDeviceData<CloudflareDevice[]>('/devices/physical-devices', query && {
      ...query,
      per_page: 30,
      sort_by: 'created_at',
      sort_order: 'desc',
      active_registrations: 'only',
      include: 'last_seen_registration.policy'
    });
  }

  getPhysicalDevice(id: string) {
    return this.readDeviceData<CloudflareDevice>(`/devices/physical-devices/${encodeURIComponent(id)}`, {
      include: 'last_seen_registration.policy'
    });
  }

  getDeviceRegistrations(id: string, cursor?: string) {
    return this.readDeviceData<CloudflareDeviceRegistration[]>('/devices/registrations', {
      'device.id': id,
      status: 'all',
      include: 'policy',
      sort_by: 'last_seen_at',
      sort_order: 'desc',
      per_page: 100,
      cursor
    });
  }

  getDeviceTelemetry(id: string) {
    return this.readDeviceData<CloudflareDeviceTelemetry | null>(`/dex/devices/${encodeURIComponent(id)}/fleet-status/live`, { since_minutes: 60 }, true);
  }

  getDeviceHistory(id: string, from: string, to: string) {
    return this.readDeviceData<CloudflareDeviceHistory | null>(`/dex/devices/${encodeURIComponent(id)}/fleet-status/over-time`, { from, to, interval: 'hour' });
  }

  getDeviceSyntheticTests(id: string, page: number) {
    return this.readDeviceData<CloudflareSyntheticTests>('/dex/tests/overview', { deviceId: id, page, per_page: 25 });
  }

  async getDevicePostureRules(): Promise<CloudflareResponse<CloudflareDevicePostureRule[]>> {
    const { accountId } = await this.getClient();
    try {
      return await this.apiRequest<CloudflareDevicePostureRule[]>('GET', `/accounts/${accountId}/devices/posture`);
    } catch (e: unknown) {
      this.handleError('getDevicePostureRules', e as Error);
      return {
        result: [],
        success: false,
        errors: [{ code: 500, message: (e as Error).message }],
        messages: [(e as Error).message || 'An error occurred while fetching device posture rules']
      };
    }
  }

  async createDevicePostureClient() {
    const client = await this.getClient();
    const path = (id: string) => `/accounts/${client.accountId}/devices/posture/${encodeURIComponent(id)}`;
    return {
      accountId: client.accountId,
      get: (id: string) => this.apiRequest<CloudflareDevicePostureRule>('GET', path(id), undefined, undefined, client),
      update: (id: string, update: Omit<CloudflareDevicePostureRule, 'id' | 'enabled'>) =>
        this.apiRequest<CloudflareDevicePostureRule>('PUT', path(id), update, undefined, client),
    };
  }

  //#endregion

  //#region Reuasable Lists API Requests

  async getGatewayLists(): Promise<CloudflareResponse<ReusableList[]>> {
    const { accountId } = await this.getClient();
    try {
      return await this.apiRequest<ReusableList[]>('GET', `/accounts/${accountId}/gateway/lists`);
    } catch (e: unknown) {
      this.handleError('getGatewayLists', e as Error);
      return {
        result: [],
        success: false,
        errors: [{ code: 500, message: (e as Error).message }],
        messages: [(e as Error).message || 'An error occurred while fetching gateway lists']
      };
    }
  }

  async createGatewayList(payload: CreateReusableList): Promise<CloudflareResponse<ReusableList>> {
    const client = await this.getClient();
    return this.gatewayListWrite('POST', `/accounts/${encodeURIComponent(client.accountId)}/gateway/lists`, payload, client);
  }

  async createGatewayListClient() {
    const client = await this.getClient();
    const path = (id: string) => `/accounts/${encodeURIComponent(client.accountId)}/gateway/lists/${encodeURIComponent(id)}`;
    const metadata = async (id: string) => {
      const { success, result } = await this.apiRequest<ReusableList>('GET', path(id), undefined, undefined, client);
      if (!success || result?.id !== id || typeof result.type !== 'string') throw new Error('Cloudflare returned invalid list details.');
      return result;
    };

    return {
      accountId: client.accountId,
      snapshot: async (id: string): Promise<ReusableList> => {
        const list = await metadata(id);
        const records = await this.getAllRecords(async (page, per_page) => {
          const response = await this.apiRequest<ReusableListEntry[]>('GET', path(id) + '/items', undefined, { page, per_page }, client);
          return { ...response, result: response.result?.map(item => {
            if (typeof item.value !== 'string') throw new Error('Cloudflare returned an invalid list item.');
            return { ...item, id: item.value };
          }) };
        }, 'Gateway list item', 1000);
        const after = await metadata(id);
        const expected = list.item_count ?? list.count;
        if ((expected !== undefined && expected !== records.length) || expected !== (after.item_count ?? after.count) ||
            after.updated_at !== list.updated_at || after.name !== list.name || after.description !== list.description || after.type !== list.type) {
          throw new ConflictException('The list changed or Cloudflare returned incomplete entries. Refresh the list and try again.');
        }
        const items = records.map(({ value, description, created_at }) => ({ value, description, created_at }));
        return { ...after, items, count: items.length };
      },
      patch: (id: string, payload: ReusableListChange) => this.gatewayListWrite('PATCH', path(id), payload, client),
      metadata: (id: string, payload: Partial<ReusableListMetadata>) => this.gatewayListWrite('PUT', path(id), payload, client),
    };
  }

  private async gatewayListWrite(method: 'POST' | 'PATCH' | 'PUT', path: string, payload: unknown, client: Awaited<ReturnType<CloudflareService['getClient']>>) {
    const response = await this.apiRequest<ReusableList>(method, path, payload, undefined, client);
    if (!response.success) {
      const detail = this.providerErrorDetail(response, [client.headers['X-Auth-Key'], client.email]);
      throw new CloudflareRequestError('Cloudflare rejected the list change.', undefined, detail);
    }
    return response;
  }

  //#endregion

  //#region Firewall Rules API Requests

  async getGatewayRules(): Promise<CloudflareResponse<CloudflareGatewayRule[]>> {
    const client = await this.getClient();
    return this.apiRequest<CloudflareGatewayRule[]>('GET', `/accounts/${client.accountId}/gateway/rules`, undefined, undefined, client);
  }

  async getGatewayRule(ruleId: string): Promise<CloudflareResponse<CloudflareGatewayRule>> {
    const client = await this.getClient();
    return this.apiRequest<CloudflareGatewayRule>('GET', `/accounts/${client.accountId}/gateway/rules/${encodeURIComponent(ruleId)}`, undefined, undefined, client);
  }

  async createGatewayRule(payload: Partial<CloudflareGatewayRule>): Promise<CloudflareResponse<CloudflareGatewayRule>> {
    const client = await this.getClient();
    const response = await this.apiRequest<CloudflareGatewayRule>('POST', `/accounts/${client.accountId}/gateway/rules`, payload, undefined, client);
    if (!response.success) {
      const detail = this.providerErrorDetail(response, [client.headers['X-Auth-Key'], client.email]);
      throw new CloudflareRequestError('Cloudflare rejected the Gateway rule.', undefined, detail);
    }
    return response;
  }

  async updateGatewayRule(ruleId: string, payload: Partial<CloudflareGatewayRule>): Promise<CloudflareResponse<CloudflareGatewayRule>> {
    const client = await this.getClient();
    const response = await this.apiRequest<CloudflareGatewayRule>('PUT', `/accounts/${client.accountId}/gateway/rules/${encodeURIComponent(ruleId)}`, payload, undefined, client);
    if (!response.success) {
      const detail = this.providerErrorDetail(response, [client.headers['X-Auth-Key'], client.email]);
      throw new CloudflareRequestError('Cloudflare rejected the Gateway rule update.', undefined, detail);
    }
    return response;
  }

  async deleteGatewayRule(ruleId: string): Promise<CloudflareResponse<{ id: string }>> {
    const { accountId } = await this.getClient();
    return this.apiRequest('DELETE', `/accounts/${accountId}/gateway/rules/${encodeURIComponent(ruleId)}`);
  }

  async getContentCategories(): Promise<CloudflareResponse<CloudflareContentCategory[]>> {
    const { accountId } = await this.getClient();
    const res = await this.apiRequest<CloudflareContentCategory[]>('GET', `/accounts/${accountId}/gateway/categories`);
    return res;
  }

  async getGatewayAppTypes(): Promise<CloudflareResponse<FirewallAppType[]>> {
    const { accountId } = await this.getClient();
    return await this.apiRequest<FirewallAppType[]>('GET', `/accounts/${accountId}/gateway/app_types`);
  }

  async getGatewayUiOptions(): Promise<CloudflareResponse<any>> {
    const { accountId } = await this.getClient();
    return this.apiRequest<any>('GET', `/accounts/${accountId}/gateway/wf/ui_options`);
  }

  async getDlpFileTypes(): Promise<CloudflareResponse<any>> {
    const { accountId } = await this.getClient();
    return this.apiRequest<any>('GET', `/accounts/${accountId}/dlp/filetypes?legacy=false`);
  }
  //#endregion

  //#region Logs API Requests
  async getDNSLogs(query: string): Promise<CloudflareResponse<CloudflareTrafficLog<CloudflareDNSLog>>> {
    const { accountId } = await this.getClient();
    return this.apiRequest<CloudflareTrafficLog<CloudflareDNSLog>>('GET', `/accounts/${accountId}/gateway-analytics/activities${query ? `?${query}` : ''}`);
  }

  async getNetworkLogs(query: string): Promise<CloudflareResponse<CloudflareTrafficLog<CloudflareNetworkLog>>> {
    const { accountId } = await this.getClient();
    return this.apiRequest<CloudflareTrafficLog<CloudflareNetworkLog>>('GET', `/accounts/${accountId}/gateway-analytics/activities/l4${query ? `?${query}` : ''}`);
  }

  async getHTTPLogs(query: string): Promise<CloudflareResponse<CloudflareTrafficLog<CloudflareHTTPLog>>> {
    const { accountId } = await this.getClient();
    return await this.apiRequest<CloudflareTrafficLog<CloudflareHTTPLog>>('GET', `/accounts/${accountId}/gateway-analytics/activities/http${query ? `?${query}` : ''}`);
  }

  private logPageReader(client: Awaited<ReturnType<CloudflareService['getClient']>>) {
    const path = `/accounts/${client.accountId}/gateway-analytics/activities`;
    const pages = <T>(category: string, suffix: string, query: string, id: (log: T) => string) =>
      gatewayLogPages(category, query, id, params =>
        this.apiRequest<CloudflareTrafficLog<T>>('GET', path + suffix, undefined, params, client));
    return {
      dns: (query: string) => pages<CloudflareDNSLog>('DNS', '', query, log => log.query_id),
      l4: (query: string) => pages<CloudflareNetworkLog>('Network', '/l4', query, log => log.session_id),
      http: (query: string) => pages<CloudflareHTTPLog>('HTTP', '/http', query, log => log.request_id),
    };
  }

  async createGatewayLogReader() {
    const client = await this.getClient();
    const reader = this.logPageReader(client);
    const query = (from: number, to: number) => `from=${from}&to=${to}`;
    return {
      accountId: client.accountId,
      dns: (from: number, to: number) => reader.dns(query(from, to)),
      l4: (from: number, to: number) => reader.l4(query(from, to)),
      http: (from: number, to: number) => reader.http(query(from, to)),
    };
  }

  async createGatewayLogLabelReader(accountId: string) {
    const client = await this.getClient();
    if (client.accountId.trim().toLowerCase() !== accountId) throw new Error('The configured log account changed.');
    const scope = `/accounts/${encodeURIComponent(client.accountId)}`;
    return {
      rules: () => this.apiRequest<CloudflareGatewayRule[]>('GET', `${scope}/gateway/rules`, undefined, undefined, client),
      devices: (cursor?: string) => this.apiRequest<CloudflareDevice[]>('GET', `${scope}/devices/physical-devices`, undefined,
        { per_page: 100, cursor }, client),
    };
  }

  async getTrafficLogs(dnsQuery: string, l4Query: string, httpQuery: string): Promise<CloudflareResponse<{ dns: CloudflareDNSLog[]; l4: CloudflareNetworkLog[]; http: CloudflareHTTPLog[] }>> {
    try {
      const reader = this.logPageReader(await this.getClient());
      const [dns, l4, http] = await Promise.all([
        collectGatewayLogs(reader.dns(dnsQuery)),
        collectGatewayLogs(reader.l4(l4Query)),
        collectGatewayLogs(reader.http(httpQuery)),
      ]);
      return {
        success: true,
        messages: [],
        errors: [],
        result: { dns, l4, http }
      };
    } catch (e: unknown) {
      return {
        success: false,
        messages: [e instanceof Error ? e.message : 'An error occurred while fetching logs'],
        errors: [{ code: 500, message: e instanceof Error ? e.message : 'An error occurred while fetching logs' }],
        result: { dns: [], l4: [], http: [] }
      };
    }
  }

  async get24HrLogs(): Promise<CloudflareResponse<{ dns: CloudflareDNSLog[]; l4: CloudflareNetworkLog[]; http: CloudflareHTTPLog[] }>> {
    const to = parseInt((new Date().getTime() / 1000).toString());
    const from = to - 24 * 60 * 60;
    const query = `from=${from}&to=${to}`;
    return await this.getTrafficLogs(query, query, query);
  }
  //#endregion

  //#region Cloudflare Verification Requests
  async verifyCredentials(email: string, accountId: string, apiKey: string): Promise<SetupVerificationResult> {
    const validAccountId = /^[a-f0-9]{32}$/i.test(accountId);
    const result: SetupVerificationResult = {
      credentials: { success: false, message: 'Enter a valid Cloudflare email and Global API Key.' },
      account: {
        success: false,
        message: validAccountId ? 'Cloudflare account has not been verified.' : 'Enter a 32-character hexadecimal Cloudflare Account ID.'
      }
    };
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !apiKey || /\s/.test(apiKey)) return result;

    const options = {
      headers: { 'X-Auth-Email': email, 'X-Auth-Key': apiKey },
      timeout: 8000,
      maxRedirects: 0,
      validateStatus: () => true,
    };
    try {
      const { data, status } = await axios.get<CloudflareResponse<{ email?: string }>>(`${this.BASE_URL}/user`, options);
      if (status !== 200 || data?.success !== true) {
        result.credentials.message = this.verificationResponseError('User details', status, data, apiKey);
        return result;
      }
      if (typeof data.result?.email !== 'string' || data.result.email.toLowerCase() !== email.toLowerCase()) {
        result.credentials.message = 'Cloudflare user details did not contain an email matching the supplied email.';
        return result;
      }
    } catch (error) {
      result.credentials.message = this.verificationConnectionError(error, 'User details');
      return result;
    }
    result.credentials = { success: true, message: 'Cloudflare email and Global API Key verified.' };
    if (!validAccountId) return result;

    try {
      const { data, status } = await axios.get<CloudflareResponse<{ id?: string; name?: string }>>(
        `${this.BASE_URL}/accounts/${accountId}`, options,
      );
      if (status !== 200 || data?.success !== true) {
        result.account.message = this.verificationResponseError('Account details', status, data, apiKey);
      } else if (typeof data.result?.id === 'string' && data.result.id.toLowerCase() === accountId.toLowerCase()) {
        result.account = { success: true, message: 'Cloudflare account details fetched and Account ID verified.' };
        result.accountName = data.result.name;
      } else {
        result.account.message = 'Cloudflare did not return details for the specified Account ID.';
      }
    } catch (error) {
      result.account.message = this.verificationConnectionError(error, 'Account details');
    }
    return result;
  }

  private verificationResponseError(stage: string, status: number, data: { errors?: unknown } | null, apiKey: string): string {
    return `${stage} (HTTP ${status}): ${this.providerErrorDetail(data, [apiKey]) || 'Cloudflare returned no error details.'}`;
  }

  private providerErrorDetail(data: { errors?: unknown } | null | undefined, secrets: (string | undefined)[]) {
    const errors = Array.isArray(data?.errors) ? data.errors.slice(0, 3) : [];
    return errors.flatMap((error: { code?: unknown; message?: unknown } | null) => {
      let message = typeof error?.message === 'string' ? error.message : '';
      for (const secret of secrets) {
        if (secret) message = message.replaceAll(secret, '[redacted]');
      }
      message = message.replace(/\bBearer\s+\S+/gi, 'Bearer [redacted]')
        .replace(/\b(x-auth-key|authorization|api[_ -]?key|token|secret|password)\s*[:=]\s*[^\s,;]+/gi, '$1=[redacted]')
        .replace(/\s+/g, ' ').trim().slice(0, 240);
      if (Number.isInteger(error?.code)) return [`Cloudflare ${error?.code}${message ? `: ${message}` : ''}`];
      return message ? [message] : [];
    }).join('; ');
  }

  private verificationConnectionError(error: unknown, stage: string): string {
    const code = axios.isAxiosError(error) ? error.code : undefined;
    if (code === 'ECONNABORTED' || code === 'ETIMEDOUT') {
      return `${stage}: Cloudflare request timed out (${code}). Try again.`;
    }
    if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
      return `${stage}: The CloudGate server could not resolve api.cloudflare.com (${code}).`;
    }
    const safeCode = code && /^[A-Z][A-Z0-9_]{1,63}$/.test(code) ? ` (${code})` : '';
    return `${stage}: The CloudGate server could not connect to api.cloudflare.com${safeCode}. Check outbound HTTPS access and try again.`;
  }
  //#endregion

  //#region Other Requests
  async importAccountMembers(): Promise<number> {
    const pageSize = 50;
    const members = new Map<string, { email: string; name: string; role: string }>();
    let expectedPages = 1;
    let expectedCount: number | undefined;
    let receivedPageSize = pageSize;
    for (let page = 1; page <= expectedPages; page++) {
      const response = await this.getAccountMembers(page, pageSize);
      if (!response.success || !Array.isArray(response.result)) {
        throw new Error('Cloudflare member import failed. No directory records were changed.');
      }
      const info = response.result_info;
      if (page === 1 && info?.total_count !== undefined) {
        expectedCount = info.total_count;
        receivedPageSize = info.per_page ?? pageSize;
        expectedPages = Math.max(1, Math.ceil(expectedCount / receivedPageSize));
        if (!Number.isSafeInteger(expectedCount) || expectedCount < 0 ||
            !Number.isSafeInteger(receivedPageSize) || receivedPageSize < 1 || expectedPages > 1000) {
          throw new Error('Cloudflare returned invalid member pagination.');
        }
      }
      if (expectedCount !== undefined && (!info || (info.page ?? page) !== page ||
          (info.per_page ?? receivedPageSize) !== receivedPageSize || info.total_count !== expectedCount)) {
        throw new Error('Cloudflare member pages changed during import. Try again.');
      }
      for (const member of response.result) {
        const id = member.id?.trim();
        if (!id || members.has(id)) throw new Error('Cloudflare returned a missing or duplicate member ID.');
        const user = member.user;
        const email = requireEmail(user?.email || member.email);
        const name = [user?.first_name, user?.last_name].filter(Boolean).join(' ').trim() ||
          user?.name?.trim() || email.split('@')[0];
        const groups = [...(member.roles ?? []), ...(member.policies ?? []).flatMap(policy => policy.permission_groups ?? [])];
        const role = groups.some(({ name }) => name === 'Super Administrator - All Privileges')
          ? 'CLOUDFLARE ADMIN' : 'MEMBER';
        members.set(id, { email, name, role });
      }
    }
    if (expectedCount !== undefined && members.size !== expectedCount) {
      throw new Error('Cloudflare returned an incomplete member list. Try again.');
    }

    await this.prisma.$transaction(async (db) => {
      for (const [id, member] of members) {
        const byId = await db.user.findUnique({ where: { cloudflareId: id } });
        const byEmail = await db.user.findUnique({ where: { email: member.email } });
        if (byEmail && (byId ? byEmail.id !== byId.id : byEmail.cloudflareId !== null)) {
          throw new Error('Cloudflare member email conflicts with an existing directory identity.');
        }
        const existing = byId ?? byEmail;
        if (existing) {
          await db.user.update({ where: { id: existing.id }, data: { ...member, cloudflareId: id } });
        } else {
          await db.user.create({ data: { ...member, cloudflareId: id } });
        }
      }
      if (expectedCount !== undefined) {
        const ids = [...members.keys()];
        await db.user.deleteMany({
          where: { cloudflareId: { not: null, ...(ids.length ? { notIn: ids } : {}) } },
        });
      }
    });
    return members.size;
  }

  async importData(): Promise<{ users: number; applications: number }> {
    console.log('Starting Cloudflare data import...');
    try {
      const snapshotStartedAt = new Date();
      const users = await this.importAccountMembers();
      const [zoneResponse, tunnels, accessApps] = await Promise.all([
        this.getZones(true),
        this.getAllRecords((page, size) => this.getTunnels(page, size), 'tunnel'),
        this.getAllAccessApps(),
      ]);
      if (!zoneResponse.success || !Array.isArray(zoneResponse.result)) {
        throw new Error('Cloudflare returned an incomplete DNS zone list.');
      }
      const dns = (await Promise.all(zoneResponse.result.map(zone =>
        this.getAllRecords((page, size) => this.getDnsRecords(zone.id, undefined, page, size), 'DNS record'),
      ))).flat();
      const tunnelTargets = new Set(dns.flatMap(record => record.type === 'CNAME' && record.content
        ? [record.content.trim().toLowerCase().replace(/\.$/, '')] : []));
      const publishedTunnels = tunnels.filter(tunnel => {
        const id = tunnel.id.toLowerCase();
        const locallyManaged = tunnel.config_src === 'local' || (!tunnel.config_src && tunnel.remote_config === false);
        return !tunnel.deleted_at && !locallyManaged &&
          (tunnelTargets.has(id + '.cfargotunnel.com') || tunnelTargets.has(id + '.fed-cfargotunnel.com'));
      });
      const ingressByTunnel = new Map(await Promise.all(publishedTunnels.map(async tunnel => {
        const { success, result } = await this.getTunnelConfig(tunnel.id);
        if (!success || !Array.isArray(result?.config?.ingress)) {
          throw new Error('Could not read ingress for Cloudflare tunnel ' + tunnel.name + '. Applications were not changed.');
        }
        return [tunnel.id.toLowerCase(), result.config.ingress] as const;
      })));

      const routes = findTunnelRoutes(dns, ingressByTunnel);
      const published = findPublishedTunnelHostnames(dns, ingressByTunnel);
      const accessIds = new Set(accessApps.map(app => app.id));
      const applications = await this.prisma.$transaction(async db => {
        if (await db.applicationRollback.findUnique({ where: { slot: 1 }, select: { id: true } })) {
          throw new ConflictException('Finish the pending application rollback before importing applications.');
        }
        const existing = await db.application.findMany({ orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
        if (existing.some(row => row.deletionProgress)) throw new ConflictException('Finish the pending application deletion before importing applications.');
        const reservedAccessIds = new Set(existing.flatMap(row =>
          row.exposureType === ApplicationExposureTypeEnum.LOCAL && row.accessAppId ? [row.accessAppId] : [],
        ));
        const markers = await db.unpublishedTunnelHostname.findMany();
        // An in-flight import may have fetched the old route before it was removed.
        const republished = new Set(markers.filter(marker => marker.removedAt < snapshotStartedAt && published.has(marker.hostname))
          .map(marker => marker.hostname));
        const unpublished = new Set(markers.filter(marker => !republished.has(marker.hostname)).map(marker => marker.hostname));
        const projected = projectApplications(accessApps, routes.filter(route => !unpublished.has(route.hostname)), reservedAccessIds, unpublished);
        const { writes, removed } = reconcileApplications(projected, existing, accessIds);
        for (const { id, data } of writes) {
          if (id) await db.application.update({ where: { id }, data });
          else await db.application.create({ data });
        }
        if (removed.length) await db.application.deleteMany({ where: { id: { in: removed } } });
        if (republished.size) await db.unpublishedTunnelHostname.deleteMany({ where: { hostname: { in: [...republished] } } });
        return writes.length;
      });

      const results = { users, applications };
      console.log('Import completed successfully:', results);
      return results;
    } catch (error) {
      this.handleError('importData', error as Error);
      throw error;
    }
  }
  //#endregion

  //#region R2 Storage Requests
  async getBuckets(): Promise<CloudflareResponse<CloudflareR2ObjectStorage[]>> {
    const { accountId } = await this.getClient();
    try {
      const res = await this.apiRequest('GET', `/accounts/${accountId}/r2/buckets`);
      return {
        result: (res.result as any).buckets as CloudflareR2ObjectStorage[],
        success: true,
        messages: [],
        errors: []
      };
    } catch (e: unknown) {
      this.handleError('getBuckets', e as Error);
      return {
        result: [],
        success: false,
        errors: [{ code: 500, message: (e as Error).message }],
        messages: [(e as Error).message || 'An error occurred while fetching R2 Object Storages']
      };
    }
  }

  async getBucket(bucket: string): Promise<CloudflareResponse<CloudflareR2ObjectStorage>> {
    const { accountId } = await this.getClient();
    try {
      const res = await this.apiRequest('GET', `/accounts/${accountId}/r2/buckets/${bucket}`);
      return {
        result: res.result as CloudflareR2ObjectStorage,
        success: true,
        messages: [],
        errors: []
      };
    } catch (e: unknown) {
      this.handleError('getBucket', e as Error);
      return {
        result: {} as CloudflareR2ObjectStorage,
        success: false,
        errors: [{ code: 500, message: (e as Error).message }],
        messages: [(e as Error).message || 'An error occurred while fetching R2 Object Storage']
      };
    }
  }

  async createBucket(bucket: string) {
    const { accountId } = await this.getClient();
    return this.apiRequest('POST', `/accounts/${accountId}/r2/buckets`, { name: bucket, storageClass: 'Standard' });
  }

  async deleteBucket(bucket: string) {
    const { accountId } = await this.getClient();
    return this.apiRequest('DELETE', `/accounts/${accountId}/r2/buckets/${bucket}`);
  }

  async getBucketCustomDomains(bucket: string): Promise<CloudflareResponse<CloudflareR2BucketDomain[]>> {
    const { accountId } = await this.getClient();
    try {
      const res = await this.apiRequest('GET', `/accounts/${accountId}/r2/buckets/${bucket}/domains/custom`);
      return {
        result: (res.result as any).domains.map(
          (domain): CloudflareR2BucketDomain => ({
            domain: domain.domain,
            enabled: !!domain.enabled,
            id: domain.zoneId,
            status: {
              ssl: domain.status.ssl,
              ownership: domain.status.ownership
            }
          })
        ),
        success: true,
        messages: [],
        errors: []
      };
    } catch (e: unknown) {
      this.handleError('getBucketCustomDomain', e as Error);
      return {
        result: [],
        success: false,
        errors: [{ code: 500, message: (e as Error).message }],
        messages: [(e as Error).message || 'An error occurred while fetching R2 Bucket Domain']
      };
    }
  }

  async getBucketDevDomain(bucket: string): Promise<CloudflareResponse<CloudflareR2BucketDomain>> {
    const { accountId } = await this.getClient();
    try {
      const res = await this.apiRequest('GET', `/accounts/${accountId}/r2/buckets/${bucket}/domains/custom`);
      const data = res.result as any;
      return {
        result: {
          domain: data.domain,
          id: data.bucketId,
          enabled: !!data.enabled
        },
        success: true,
        messages: [],
        errors: []
      };
    } catch (e: unknown) {
      this.handleError('getBucketCustomDomain', e as Error);
      return {
        result: {} as CloudflareR2BucketDomain,
        success: false,
        errors: [{ code: 500, message: (e as Error).message }],
        messages: [(e as Error).message || 'An error occurred while fetching R2 Bucket Domain']
      };
    }
  }

  async getR2Objects(bucket: string): Promise<CloudflareResponse<CloudflareR2Object[]>> {
    const { accountId } = await this.getClient();
    try {
      const res = await this.apiRequest('GET', `/accounts/${accountId}/r2/buckets/${bucket}/objects`);
      return {
        result: (res.result as any[]).map(
          (object): CloudflareR2Object => ({
            key: object.key,
            etag: object.etag,
            http_metadata: object.http_metadata,
            last_modified: object.last_modified,
            size: object.size,
            storage_class: object.storage_class
          })
        ),
        success: true,
        messages: [],
        errors: []
      };
    } catch (e: unknown) {
      this.handleError('getR2Objects', e as Error);
      return {
        result: [],
        success: false,
        errors: [{ code: 500, message: (e as Error).message }],
        messages: [(e as Error).message || 'An error occurred while fetching R2 Objects']
      };
    }
  }

  async deleteR2Object(bucket: string, objectKey: string): Promise<CloudflareResponse<null>> {
    const { accountId } = await this.getClient();
    try {
      return await this.apiRequest('DELETE', `/accounts/${accountId}/r2/buckets/${bucket}/objects/${encodeURIComponent(objectKey)}`);
    } catch (e: unknown) {
      this.handleError('deleteR2Object', e as Error);
      return {
        result: null,
        success: false,
        errors: [{ code: 500, message: (e as Error).message }],
        messages: [(e as Error).message || 'An error occurred while deleting R2 Object']
      };
    }
  }

  async createR2Object(bucket: string, objectKey: string, data: Buffer | ReadableStream | Blob): Promise<CloudflareResponse<CloudflareR2Object>> {
    const { accountId } = await this.getClient();
    try {
      const res = await this.apiRequest('PUT', `/accounts/${accountId}/r2/buckets/${bucket}/objects/${objectKey}`, data);
      const r2Object = res.result as any;
      return {
        result: {
          key: objectKey,
          etag: r2Object?.etag || '',
          http_metadata: r2Object?.http_metadata || {},
          last_modified: r2Object?.last_modified || '',
          size: r2Object?.size || 0,
          storage_class: r2Object?.storage_class || ''
        },
        success: true,
        messages: [],
        errors: []
      };
    } catch (e: unknown) {
      this.handleError('createR2Object', e as Error);
      return {
        result: {} as CloudflareR2Object,
        success: false,
        errors: [{ code: 500, message: (e as Error).message }],
        messages: [(e as Error).message || 'An error occurred while creating R2 Object']
      };
    }
  }

  async getR2Object(bucket: string, objectKey: string): Promise<any> {
    const { headers, accountId } = await this.getClient();
    try {
      const url = `${this.BASE_URL}/accounts/${accountId}/r2/buckets/${bucket}/objects/${objectKey}`;
      const res = await axios.get(url, { headers: { ...headers }, responseType: 'arraybuffer' });
      const buffer = Buffer.from(res.data);
      return buffer;
    } catch (e: unknown) {
      this.handleError('getR2Object', e as Error);
      return null;
    }
  }

  //#endregion
}
