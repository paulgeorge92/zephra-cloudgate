/* eslint-disable @typescript-eslint/no-unsafe-function-type */
import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma.service';
import { decrypt } from '../utils/crypto.util';
import { normalizeEmail, requireEmail } from '../users/identity.util';
import axios, { AxiosResponse } from 'axios';

import { CloudflareTunnelConfig, CloudflareAccessApplication, CloudflareMember, CloudflareResponse, CloudflareNetworkRoute, CloudflareAccountRole, CloudflareZone, CloudflareTunnelWithToken, CloudflareTunnel, CloudflareDevice, CloudflareTunnelConnectionDetail, CloudflareDNSRecord, CloudflareAccessPolicy, CloudflareContentCategory, CloudflareDevicePostureRule, CloudflareGatewayRule, CloudflareTrafficLog, CloudflareHTTPLog, CloudflareDNSLog, CloudflareNetworkLog, CloudflareIngressRule, CloudflareR2ObjectStorage, CloudflareR2BucketDomain, CloudflareR2Object } from './cloudflare.types';
import { ApplicationExposureTypeEnum, FirewallAppType, ReusableList, SetupVerificationResult } from '../shared/types';

const CONFIG_KEYS = {
  CF_ACCOUNT_ID: 'cf_account_id',
  CF_EMAIL: 'cf_email',
  CF_GLOBAL_API_KEY: 'cf_global_api_key',
  CF_API_TOKEN: 'cf_api_token'
} as const;

type ConfigKey = (typeof CONFIG_KEYS)[keyof typeof CONFIG_KEYS];

@Injectable()
export class CloudflareService {
  private readonly BASE_URL = 'https://api.cloudflare.com/client/v4';
  private legacyConfigChecked = false;

  constructor(private prisma: PrismaService) {}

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

    return { accountId, headers };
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

  private async apiRequest<T>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, data?: any, params?: any): Promise<CloudflareResponse<T>> {
    const { headers } = await this.getClient();
    const url = `${this.BASE_URL}${path}`;

    try {
      const response: AxiosResponse<any> = await axios({ method, url, data, params, headers });

      const cfData = response.data;
      return {
        result: cfData.result as T,
        success: cfData.success,
        errors: cfData.errors || [],
        messages: cfData.messages || [],
        result_info: cfData.result_info
      };
    } catch (error: any) {
      const errorData = error.response?.data || {};
      throw new Error(errorData.errors?.[0]?.message || error.message || 'Cloudflare API Request Failed');
    }
  }

  //#endregion

  //#region Helper Functions
  private formatUrl(url: string | undefined): string {
    if (!url) return '';
    const protocolRegex = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//;
    if (protocolRegex.test(url)) {
      return url;
    }
    return `https://${url}`;
  }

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

  async deleteAccountMemberByEmail(email: string, cloudflareId?: string) {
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

      return this.apiRequest('DELETE', `/accounts/${accountId}/members/${memberId}`);
    } catch (e: unknown) {
      this.handleError('deleteAccountMemberByEmail', e as Error);
    }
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
    return this.apiRequest<CloudflareTunnel>('GET', `/accounts/${accountId}/cfd_tunnel/${id}`);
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

  async getZones(): Promise<CloudflareResponse<CloudflareZone[]>> {
    try {
      const response = await this.apiRequest<CloudflareZone[]>('GET', '/zones', null, { per_page: 50 });
      let zones = response.result || [];
      const info = response.result_info;

      if (info && info.total_pages > 1) {
        for (let p = 2; p <= info.total_pages; p++) {
          const paginated = await this.apiRequest<CloudflareZone[]>('GET', '/zones', null, { per_page: 50, page: p });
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

  async getDnsRecords(zoneId: string, name?: string): Promise<CloudflareResponse<CloudflareDNSRecord[]>> {
    const params: any = { per_page: 5000 };
    if (name) {
      params.name = name;
    }
    return this.apiRequest<CloudflareDNSRecord[]>('GET', `/zones/${zoneId}/dns_records`, null, params);
  }

  async createDnsRecord(zoneId: string, data: any): Promise<CloudflareResponse<CloudflareDNSRecord>> {
    return this.apiRequest<CloudflareDNSRecord>('POST', `/zones/${zoneId}/dns_records`, data);
  }

  async deleteDnsRecord(zoneId: string, recordId: string): Promise<CloudflareResponse<{ id: string }>> {
    return this.apiRequest('DELETE', `/zones/${zoneId}/dns_records/${recordId}`);
  }

  //#endregion

  //#region Application and Access API Requests

  async getAccessApps(): Promise<CloudflareResponse<CloudflareAccessApplication[]>> {
    const { accountId } = await this.getClient();
    return this.apiRequest<CloudflareAccessApplication[]>('GET', `/accounts/${accountId}/access/apps`, null, { per_page: 100 });
  }

  async getAccessApp(id: string): Promise<CloudflareResponse<CloudflareAccessApplication>> {
    const { accountId } = await this.getClient();
    return this.apiRequest<CloudflareAccessApplication>('GET', `/accounts/${accountId}/access/apps/${id}`);
  }

  async createAccessApp(data: CloudflareAccessApplication): Promise<CloudflareResponse<CloudflareAccessApplication>> {
    const { accountId } = await this.getClient();
    return this.apiRequest<CloudflareAccessApplication>('POST', `/accounts/${accountId}/access/apps`, data);
  }

  async updateAccessApp(appId: string, data: CloudflareAccessApplication): Promise<CloudflareResponse<CloudflareAccessApplication>> {
    const { accountId } = await this.getClient();
    return this.apiRequest<CloudflareAccessApplication>('PUT', `/accounts/${accountId}/access/apps/${appId}`, data);
  }

  async deleteAccessApp(appId: string): Promise<CloudflareResponse<null>> {
    const { accountId } = await this.getClient();
    return this.apiRequest('DELETE', `/accounts/${accountId}/access/apps/${appId}`);
  }

  async getAccessPolicies(page?: number, per_page?: number): Promise<CloudflareResponse<CloudflareAccessPolicy[]>> {
    const { accountId } = await this.getClient();
    return this.apiRequest<CloudflareAccessPolicy[]>('GET', `/accounts/${accountId}/access/policies`, null, { page: page || 1, per_page: per_page || 5000 });
  }

  async getAccessPolicy(policyId: string): Promise<CloudflareResponse<CloudflareAccessPolicy>> {
    const { accountId } = await this.getClient();
    const res = await this.apiRequest<CloudflareAccessPolicy>('GET', `/accounts/${accountId}/access/policies/${policyId}`);
    res.result = { ...res.result, account_id: accountId };
    return { ...res };
  }

  async createAccessPolicy(data: any): Promise<CloudflareResponse<CloudflareAccessPolicy>> {
    const { accountId } = await this.getClient();
    return this.apiRequest<CloudflareAccessPolicy>('POST', `/accounts/${accountId}/access/policies`, data);
  }

  async deleteAccessPolicy(policyId: string): Promise<CloudflareResponse<null>> {
    const { accountId } = await this.getClient();
    return this.apiRequest('DELETE', `/accounts/${accountId}/access/policies/${policyId}`);
  }

  async getAccessGroups(): Promise<CloudflareResponse<any[]>> {
    const { accountId } = await this.getClient();
    return this.apiRequest('GET', `/accounts/${accountId}/access/groups`);
  }

  //#endregion

  //#region Device API Requests
  async getDevices(): Promise<CloudflareResponse<CloudflareDevice[]>> {
    const { accountId } = await this.getClient();
    try {
      return await this.apiRequest<CloudflareDevice[]>('GET', `/accounts/${accountId}/devices`);
    } catch (e: unknown) {
      this.handleError('getDevices', e as Error);
      return {
        result: [],
        success: false,
        errors: [{ code: 500, message: (e as Error).message }],
        messages: [(e as Error).message || 'An error occurred while fetching devices']
      };
    }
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

  async getGatewayList(listId: string): Promise<CloudflareResponse<ReusableList>> {
    const { accountId } = await this.getClient();
    return this.apiRequest('GET', `/accounts/${accountId}/gateway/lists/${listId}`);
  }

  async createGatewayList(payload: any): Promise<CloudflareResponse<ReusableList>> {
    const { accountId } = await this.getClient();
    return this.apiRequest('POST', `/accounts/${accountId}/gateway/lists`, payload);
  }

  async updateGatewayList(listId: string, payload: any): Promise<CloudflareResponse<ReusableList>> {
    const { accountId } = await this.getClient();
    return this.apiRequest('PATCH', `/accounts/${accountId}/gateway/lists/${listId}`, payload);
  }

  async updateGatewayListDetails(listId: string, payload: any): Promise<CloudflareResponse<ReusableList>> {
    const { accountId } = await this.getClient();
    return this.apiRequest('PUT', `/accounts/${accountId}/gateway/lists/${listId}`, payload);
  }

  async deleteGatewayList(listId: string): Promise<CloudflareResponse<null>> {
    const { accountId } = await this.getClient();
    return this.apiRequest('DELETE', `/accounts/${accountId}/gateway/lists/${listId}`);
  }

  //#endregion

  //#region Firewall Rules API Requests

  async getGatewayRules(): Promise<CloudflareResponse<CloudflareGatewayRule[]>> {
    const { accountId } = await this.getClient();
    return this.apiRequest<CloudflareGatewayRule[]>('GET', `/accounts/${accountId}/gateway/rules`);
  }

  async getGatewayRule(ruleId: string): Promise<CloudflareResponse<CloudflareGatewayRule>> {
    const { accountId } = await this.getClient();
    return this.apiRequest<CloudflareGatewayRule>('GET', `/accounts/${accountId}/gateway/rules/${ruleId}`);
  }

  async createGatewayRule(payload: Partial<CloudflareGatewayRule>): Promise<CloudflareResponse<CloudflareGatewayRule>> {
    const { accountId } = await this.getClient();
    return this.apiRequest<CloudflareGatewayRule>('POST', `/accounts/${accountId}/gateway/rules`, payload);
  }

  async updateGatewayRule(ruleId: string, payload: Partial<CloudflareGatewayRule>): Promise<CloudflareResponse<CloudflareGatewayRule>> {
    const { accountId } = await this.getClient();
    return this.apiRequest<CloudflareGatewayRule>('PUT', `/accounts/${accountId}/gateway/rules/${ruleId}`, payload);
  }

  async deleteGatewayRule(ruleId: string): Promise<CloudflareResponse<{ id: string }>> {
    const { accountId } = await this.getClient();
    return this.apiRequest('DELETE', `/accounts/${accountId}/gateway/rules/${ruleId}`);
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

  async fetchPaginatedLogs(logFn: Function, query: string): Promise<CloudflareDNSLog[] | CloudflareNetworkLog[] | CloudflareHTTPLog[]> {
    let page = 0;
    let res;
    const allLogs: any[] = [];
    do {
      res = await logFn(`${query ? `${query}&` : '?'}page=${++page}&limit=5000`);
      allLogs.push(...(res.result.logs || []));
    } while (res.result.logs.length > 0);
    return allLogs;
  }

  async getTrafficLogs(dnsQuery: string, l4Query: string, httpQuery: string): Promise<CloudflareResponse<{ dns: CloudflareDNSLog[]; l4: CloudflareNetworkLog[]; http: CloudflareHTTPLog[] }>> {
    try {
      const [dns, l4, http] = await Promise.all([this.fetchPaginatedLogs(this.getDNSLogs.bind(this), dnsQuery), this.fetchPaginatedLogs(this.getNetworkLogs.bind(this), l4Query), this.fetchPaginatedLogs(this.getHTTPLogs.bind(this), httpQuery)]);
      return {
        success: true,
        messages: [],
        errors: [],
        result: { dns: dns as CloudflareDNSLog[], l4: l4 as CloudflareNetworkLog[], http: http as CloudflareHTTPLog[] }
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
    const errors = Array.isArray(data?.errors) ? data.errors.slice(0, 3) : [];
    const details = errors.flatMap((error: { code?: unknown; message?: unknown } | null) => {
      if (typeof error?.message !== 'string') return [];
      const message = error.message.replaceAll(apiKey, '[redacted]').replace(/\s+/g, ' ').trim().slice(0, 240);
      if (!message) return [];
      return [Number.isInteger(error.code) ? `Cloudflare ${error.code}: ${message}` : message];
    });
    return `${stage} (HTTP ${status}): ${details.join('; ') || 'Cloudflare returned no error details.'}`;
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
    const db = this.prisma;
    const results = {
      users: 0,
      applications: 0
    };

    try {
      results.users = await this.importAccountMembers();

      //Read DNS Records
      const zones = await this.getZones();
      const dnsRecords: CloudflareDNSRecord[] = [];
      const zoneDnsRecordRequests: Promise<CloudflareResponse<CloudflareDNSRecord[]>>[] = [];
      if (zones.result) {
        for (const zone of zones.result) zoneDnsRecordRequests.push(this.getDnsRecords(zone.id));
        const zoneDnsRes = await Promise.all(zoneDnsRecordRequests);
        for (const dnsRes of zoneDnsRes) dnsRecords.splice(dnsRecords.length, 0, ...dnsRes.result);
      }

      //Read Tunnel Configurations
      const tunnels = await this.getTunnels();
      const tunnelConfigurations: CloudflareIngressRule[] = [];
      const tunnelConfigRequests: Promise<CloudflareResponse<CloudflareTunnelConfig>>[] = [];
      if (tunnels.result) {
        for (const tunnel of tunnels.result) tunnelConfigRequests.push(this.getTunnelConfig(tunnel.id));
        const tunnelConfigRes = await Promise.all(tunnelConfigRequests);
        for (const tunnelConfig of tunnelConfigRes) tunnelConfigurations.splice(tunnelConfigurations.length, 0, ...(tunnelConfig.result?.config?.ingress || []));
      }

      // 2. Import Applications (Access Applications)
      console.log('Fetching access applications...');
      const appsRes = await this.getAccessApps();
      if (appsRes?.result) {
        const fetchedAppIds = new Set<string>();
        console.log(`Found ${appsRes.result.length} apps. Upserting to database...`);
        for (const cfApp of appsRes.result) {
          fetchedAppIds.add(cfApp.id || '');
          let publicUrl = '';
          let publicUrls: string[] = [];
          let destinationType = '';
          let destinationUrl = '';
          let exposureType = '';
          let dnsRecordIds: string[] = [];
          let dnsRecordId = '';
          let tunnelIds: string[] = [];
          let tunnelId = '';
          if (cfApp?.destinations?.[0]?.type === 'public' || cfApp.type === 'bookmark' || cfApp.type === 'warp') {
            publicUrls = (cfApp?.destinations?.map((url) => (url.type === 'public' ? this.formatUrl(url.uri) : this.formatUrl(cfApp.domain))) || [this.formatUrl(cfApp.domain)]).filter((url): url is string => url !== null && url !== undefined && url !== '');

            publicUrl = JSON.stringify(publicUrls.filter((url) => !!url));
            exposureType = cfApp?.policies && Array.isArray(cfApp.policies) && cfApp.policies.length > 0 ? ApplicationExposureTypeEnum.PUBLIC_WITH_ACCESS : ApplicationExposureTypeEnum.PUBLIC;

            //Set DNS Record
            dnsRecordIds = publicUrls.map((url) => dnsRecords.find((dns) => dns.name.toLowerCase() === new URL(url).host.toLowerCase())?.id || '');
            dnsRecordId = JSON.stringify(dnsRecordIds.filter((id) => !!id));

            //Set TunnelId
            //tunnelId = dnsRecords.find((dns) => dns.name.toLowerCase() === publicUrl.toLowerCase())?.content?.split('.cfargotunnel.com')[0] || '';
            tunnelIds = publicUrls.map((url) => dnsRecords.find((dns) => dns.name.toLowerCase() === new URL(url).host.toLowerCase())?.content?.split('.cfargotunnel.com')[0] || '');
            tunnelId = JSON.stringify(tunnelIds.filter((id) => !!id));

            // Set Destination URL using the first tunnel configuration that matches any public URL hostname
            const matchingTunnelConfig = tunnelConfigurations.find((config) => publicUrls.some((url) => config.hostname?.toLowerCase() === new URL(url).host.toLowerCase()));
            destinationUrl = matchingTunnelConfig?.service || '';

            destinationType = 'URI';
          } else if (cfApp?.destinations?.[0]?.type === 'private') {
            destinationUrl = `${cfApp.destinations[0].cidr?.split('/')[0]}:${cfApp.destinations[0].port_range || ''}`;
            destinationType = 'CIDR';
            exposureType = ApplicationExposureTypeEnum.WARP;
          }

          await db.application.upsert({
            where: { id: cfApp.id },
            update: {
              name: cfApp.name,
              publicUrl,
              destinationType,
              destinationUrl,
              exposureType,
              tunnelId,
              dnsRecordId,
              logoUrl: cfApp.logo_url
            },
            create: {
              id: cfApp.id,
              name: cfApp.name || '',
              publicUrl,
              destinationType,
              destinationUrl,
              exposureType,
              tunnelId,
              dnsRecordId,
              logoUrl: cfApp.logo_url
            }
          });
          results.applications++;
        }

        const localApps = await db.application.findMany({
          select: { id: true }
        });

        const orphansToDelete = localApps.filter((a) => !fetchedAppIds.has(a.id)).map((a) => a.id);

        if (orphansToDelete.length > 0) {
          console.log(`Cleaning up ${orphansToDelete.length} orphan applications...`);
          await db.application.deleteMany({
            where: { id: { in: orphansToDelete } }
          });
        }
      }

      console.log('Import completed successfully:', results);
      return results;
    } catch (e: unknown) {
      const err = e as Error;
      console.error('Import failed with error:', err.message);
      this.handleError('importData', err);
      throw e;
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
