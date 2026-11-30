import { BadGatewayException, BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import axios from 'axios';
import { Prisma, type Application as StoredApplication } from '@prisma/client';
import { PrismaService } from '../prisma.service';
import { CloudflareService } from '../cloudflare/cloudflare.service';
import { CreateApplicationData, Application, ApplicationAccessOption, ApplicationPolicyOption, ApplicationExposureTypeEnum, HealthStatus, UpdateApplicationData } from '../shared/types';
import { normalizeServerLogoUrl } from '../shared/server-branding';
import { CloudflareAccessApplication } from '../cloudflare/cloudflare.types';
import { DnsService } from '../dns/dns.service';
import { getPrivateAccessDestination, parseStoredList, validateLocalDestination } from './application-fields';
import { ApplicationEditService } from './application-edit.service';

@Injectable()
export class ApplicationsService {
  constructor(
    private prisma: PrismaService,
    private cloudflare: CloudflareService,
    private dns: DnsService,
    private edit: ApplicationEditService,
  ) {}

  private async checkHealth(destinationUrl: string): Promise<HealthStatus> {
    try {
      // Validate URL format
      const url = new URL(destinationUrl);
      
      // Check if protocol is supported (only HTTP/HTTPS)
      if (!['http:', 'https:'].includes(url.protocol)) {
        return {
          status: 'UNSUPPORTED',
          message: 'Protocol not supported. Only HTTP/HTTPS are supported.',
          statusCode: undefined
        };
      }

      // Make a HEAD request with a timeout
      const response = await axios.get(destinationUrl, {
        timeout: 5000,
        validateStatus: () => true // Don't throw on any status code
      });

      // Status codes 200-399 are considered ONLINE
      if (response.status >= 200 && response.status < 400) {
        return {
          status: 'ONLINE',
          message: response.statusText,
          statusCode: response.status
        };
      }
      // Status codes 400+ are considered OFFLINE
      else if (response.status >= 400) {
        return {
          status: 'OFFLINE',
          message: response.statusText,
          statusCode: response.status
        };
      }

      return {
        status: 'UNKNOWN',
        message: 'Unable to determine server health',
        statusCode: response.status
      };
    } catch (error: unknown) {
      // Check if it's a URL parse error or unsupported protocol
      if (error instanceof TypeError && error.message.includes('Invalid URL')) {
        return {
          status: 'UNSUPPORTED',
          message: 'Invalid URL format',
          statusCode: undefined
        };
      }

      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      
      // Connection errors, timeouts, etc. are considered OFFLINE
      return {
        status: 'OFFLINE',
        message: `Server is not responding: ${errorMessage}`,
        statusCode: undefined
      };
    }
  }

  async findAll(): Promise<Application[]> {
    const apps = await this.prisma.application.findMany({
      orderBy: { createdAt: 'desc' }
    });

    return Promise.all(apps.map(app => this.toApplication(app)));
  }

  async get(id: string): Promise<Application> {
    const app = await this.prisma.application.findUniqueOrThrow({
      where: { id }
    });
    return this.toApplication(app);
  }

  private async toApplication(app: StoredApplication): Promise<Application> {
    const tunnelIds = parseStoredList(app.tunnelId);
    const health: HealthStatus = app.exposureType === ApplicationExposureTypeEnum.LOCAL
      ? { status: 'UNKNOWN', message: 'Origin health has not been checked for this local application.' }
      : await this.checkHealth(app.destinationUrl);
    return {
      id: app.id,
      name: app.name,
      logoUrl: app.logoUrl ?? undefined,
      publicUrl: parseStoredList(app.publicUrl),
      destinationType: app.destinationType as Application['destinationType'],
      destinationUrl: app.destinationUrl,
      exposureType: app.exposureType as Application['exposureType'],
      accessAppId: app.accessAppId ?? undefined,
      tunnelId: tunnelIds[0],
      tunnelIds,
      health,
      createdAt: app.createdAt.toISOString(),
      updatedAt: app.updatedAt.toISOString()
    };
  }

  async getAccessOptions(): Promise<ApplicationAccessOption[]> {
    try {
      const [remote, linked] = await Promise.all([
        this.cloudflare.getAllAccessApps(),
        this.prisma.application.findMany({ where: { accessAppId: { not: null } }, select: { accessAppId: true } }),
      ]);
      const claimed = new Set(linked.map(app => app.accessAppId));
      return remote.map(app => ({ id: app.id, name: app.name || app.id, linked: claimed.has(app.id) }))
        .sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      throw new BadGatewayException('Could not load Cloudflare Access applications. You can still save a local application without a link.');
    }
  }

  async getPolicyOptions(): Promise<ApplicationPolicyOption[]> {
    try {
      const policies = await this.cloudflare.getAllAccessPolicies();
      return policies.map(({ id, name, decision }) => ({ id, name: name || id, decision }))
        .sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      throw new BadGatewayException('Could not load reusable Access policies from Cloudflare. Try again.');
    }
  }

  private async createLocal(data: CreateApplicationData): Promise<Application> {
    const name = typeof data.name === 'string' ? data.name.trim() : '';
    const destinationUrl = typeof data.destinationUrl === 'string' ? data.destinationUrl.trim() : '';
    if (!name) throw new BadRequestException('Enter an application name.');
    if (data.destinationType !== 'URI' && data.destinationType !== 'IP') throw new BadRequestException('Choose a destination type.');
    validateLocalDestination(destinationUrl, data.destinationType);

    const logoUrl = typeof data.logoUrl === 'string' ? normalizeServerLogoUrl(data.logoUrl) : undefined;
    if (data.logoUrl !== undefined && logoUrl === undefined) throw new BadRequestException('Enter a valid logo URL.');
    if (data.accessAppId !== undefined && (typeof data.accessAppId !== 'string' || !/^[\w-]{1,64}$/.test(data.accessAppId))) {
      throw new BadRequestException('Choose a valid Cloudflare Access application.');
    }
    if (data.createAccess !== undefined && typeof data.createAccess !== 'boolean') throw new BadRequestException('Choose a valid Access option.');
    const provisionAccess = data.createAccess === true || data.policy !== undefined;
    if (data.accessAppId && provisionAccess) throw new BadRequestException('Choose an existing Access app or create a new one.');
    if (data.accessDestination !== undefined && (!provisionAccess || typeof data.accessDestination !== 'string')) {
      throw new BadRequestException('Enter an Access destination when creating an Access application.');
    }
    const existingAccessId = data.accessAppId;
    let accessAppId = existingAccessId;
    if (existingAccessId) {
      if (await this.prisma.application.findUnique({ where: { accessAppId: existingAccessId }, select: { id: true } })) {
        throw new ConflictException('That Cloudflare Access application is already linked to a CloudGate application.');
      }
      const selected = await this.cloudflare.getAccessApp(existingAccessId).catch(() => {
        throw new BadGatewayException('CloudGate could not verify the selected Access application. Refresh the options or save without a link.');
      });
      if (!selected.success || selected.result?.id !== existingAccessId) {
        throw new BadRequestException('The selected Cloudflare Access application could not be found.');
      }
    }
    if (provisionAccess) {
      const destination = getPrivateAccessDestination(data.accessDestination?.trim() || destinationUrl);
      const policy = data.policy;
      const policyId = policy?.policyId;
      if (policy !== undefined && (!policy || !['OPEN', 'RESTRICTED'].includes(policy.type) ||
        (policy.type === 'RESTRICTED' && !policyId) || (policyId !== undefined && (typeof policyId !== 'string' || !/^[\w-]{1,64}$/.test(policyId))))) {
        throw new BadRequestException('Choose a valid reusable Cloudflare Access policy.');
      }
      if (policyId) {
        const selected = await this.cloudflare.getAccessPolicy(policyId).catch(() => {
          throw new BadGatewayException('Could not verify the selected Access policy. Refresh the policies and try again.');
        });
        if (!selected.success || selected.result?.id !== policyId) throw new BadRequestException('The selected Access policy could not be found.');
      }
      const created = await this.cloudflare.createAccessApp({
        name, type: 'self_hosted', destinations: [destination], allow_authenticate_via_warp: true,
        app_launcher_visible: false, ...(policyId ? { policies: [{ id: policyId }] } : {}),
      }).catch(() => { throw new BadGatewayException('Cloudflare could not create the Access application. Verify the destination and Access permissions, then try again.'); });
      if (!created.success || !created.result?.id) throw new BadGatewayException('Cloudflare did not confirm creation of the Access application.');
      accessAppId = created.result.id;
    }
    let app: StoredApplication;
    try {
      app = await this.prisma.application.create({ data: {
        name, logoUrl: logoUrl || null, destinationUrl, destinationType: data.destinationType,
        exposureType: ApplicationExposureTypeEnum.LOCAL, accessAppId,
      } });
    } catch (error) {
      if (provisionAccess && accessAppId) {
        const rolledBack = await this.cloudflare.deleteAccessApp(accessAppId).then(result => result.success, () => false);
        if (!rolledBack) {
          throw new BadGatewayException(`CloudGate could not save the local record or remove the new Access application (${accessAppId}). Check Cloudflare before retrying.`);
        }
      }
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('That Cloudflare Access application is already linked to a CloudGate application.');
      }
      throw error;
    }
    return this.toApplication(app);
  }

  async create(data: CreateApplicationData): Promise<Application> {
    if (!data || !Object.values(ApplicationExposureTypeEnum).includes(data.exposureType)) {
      throw new BadRequestException('Choose a valid application exposure.');
    }
    if (data.exposureType === ApplicationExposureTypeEnum.LOCAL) return this.createLocal(data);
    if (data.accessAppId !== undefined || data.createAccess !== undefined || data.accessDestination !== undefined) {
      throw new BadRequestException('These Access options apply to local applications.');
    }
    const { tunnelId, policy, ...rest } = data;
    let dnsRecordId: string | undefined = undefined;
    let accessAppId: string | undefined = undefined;
    try {
      // 1. Create DNS Record and Tunnel Configuration for Public and Public with Access Apps
      if (rest.exposureType !== ApplicationExposureTypeEnum.WARP) {
        const publicUrls = rest.publicUrl as string[];
        const tunnelConfig = await this.cloudflare.getTunnelConfig(tunnelId || '');
        for (const publicUrl of publicUrls) {
          //Create a DNS record if tunnelId is provided
          const dnsRecord = await this.dns.create(rest.zoneId || '', publicUrl || '', tunnelId || '', `DNS record for ${rest.name} Ingress Rule`);
          dnsRecordId = dnsRecord.result.id;

         
          if (tunnelConfig.result.config.ingress.find((i) => i.hostname === rest.publicUrl)) {
            console.log('Tunnel config already has the hostname, skipping update');
          } else {
            tunnelConfig.result.config.ingress.splice(tunnelConfig.result.config.ingress.length - 1, 0, {
              hostname: publicUrl || '',
              service: rest.destinationUrl || ''
            });
           
          }
        }
        await this.cloudflare.updateTunnelConfig(tunnelId || '', tunnelConfig.result.config);
      }

      // 2. Create Access App if WARP or Public with Access
      const appConfig: CloudflareAccessApplication = {
        name: rest.name,
        type: rest.exposureType == ApplicationExposureTypeEnum.PUBLIC ? 'bookmark' : 'self_hosted',
        destinations: [],
        allow_iframe: false,
        app_launcher_visible: true,
        logo_url: rest.logoUrl
      };
      if (rest.exposureType != ApplicationExposureTypeEnum.WARP) {
        appConfig.destinations!.push({
          type: 'public',
          uri: `${rest.publicUrl}`
        });
      } else {
        const ip = rest.destinationUrl.split('://')[1];
        appConfig.destinations!.push({
          type: 'private',
          cidr: ip.split(':')[0],
          port_range: ip.split(':')[1]
        });
        appConfig.allow_authenticate_via_warp = true;
      }

      if (policy && policy.policyId) {
        appConfig.policies = [
          {
            id: policy.policyId
          }
        ];
      }

      const accessApp = await this.cloudflare.createAccessApp(appConfig);
      if (!accessApp.success || !accessApp.result?.id) throw new BadGatewayException('Cloudflare did not confirm creation of the Access application.');
      accessAppId = accessApp.result.id;

      // 3. Save Application to Local Database
      const app = await this.prisma.application.create({
        data: {
          accessAppId,
          name: rest.name,
          logoUrl: rest.logoUrl ?? null,
          publicUrl: JSON.stringify(rest.publicUrl ?? []),
          destinationType: rest.destinationType,
          destinationUrl: rest.destinationUrl,
          exposureType: rest.exposureType,
          tunnelId: tunnelId || null,
          dnsRecordId: dnsRecordId || null
        }
      });

      return await this.toApplication(app);
    } catch (e: unknown) {
      // rollback DNS in case of any failure during the creation process
      if (dnsRecordId) {
        await this.dns.delete(rest.zoneId!, dnsRecordId);
      }

      //rollback Tunnel config in case of any failure during the creation process
      if (tunnelId && rest.exposureType != ApplicationExposureTypeEnum.WARP) {
        const tunnelConfig = await this.cloudflare.getTunnelConfig(tunnelId);
        tunnelConfig.result.config.ingress = tunnelConfig.result.config.ingress.filter((i) => i.hostname !== rest.publicUrl);
        await this.cloudflare.updateTunnelConfig(tunnelId, tunnelConfig.result.config);
      }

      // rollback Access App in case of any failure during the creation process
      if (accessAppId) {
        await this.cloudflare.deleteAccessApp(accessAppId);
      }
      console.error('ApplicationsService.create Error:', e);
      throw e;
    }
  }

  async update(id: string, data: UpdateApplicationData): Promise<Application> {
    return this.toApplication(await this.edit.update(id, data));
  }

  async delete(id: string): Promise<{ id: string }> {
    await this.prisma.application.delete({ where: { id } });
    //Add delete ops from cloudflare well
    return { id };
  }
}
