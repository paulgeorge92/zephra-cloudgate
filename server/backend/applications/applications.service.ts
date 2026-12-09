import { BadGatewayException, BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import axios from 'axios';
import { Prisma, type Application as StoredApplication } from '@prisma/client';
import { PrismaService } from '../prisma.service';
import { CloudflareService } from '../cloudflare/cloudflare.service';
import { CreateApplicationData, Application, ApplicationAccessOption, ApplicationPolicyOption, ApplicationExposureTypeEnum, HealthStatus, UpdateApplicationData } from '../shared/types';
import { normalizeServerLogoUrl } from '../shared/server-branding';
import { getPrivateAccessDestination, parseStoredList, validateLocalDestination } from './application-fields';
import { ApplicationEditService, type AccessPlan } from './application-edit.service';
import { readLoginMethods } from './application-login-methods';
import { readApplicationPolicySettings } from './application-policy-set';
import { rememberResources } from './application-resources';
import { assertApplicationAssignmentsAvailable, newApplicationAssignments } from './application-assignments';
import { AccessGrantsService } from '../mail/access-grants.service';

@Injectable()
export class ApplicationsService {
  constructor(
    private prisma: PrismaService,
    private cloudflare: CloudflareService,
    private edit: ApplicationEditService,
    private grants: AccessGrantsService,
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
      sharedPublicHostnames: parseStoredList(app.sharedPublicHostnames),
      destinationType: app.destinationType as Application['destinationType'],
      destinationUrl: app.destinationUrl,
      exposureType: app.exposureType as Application['exposureType'],
      accessAppId: app.accessAppId ?? undefined,
      deletionPending: !!app.deletionProgress,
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
    } catch (error) {
      throw new BadGatewayException('Could not load Cloudflare Access applications. You can still save a local application without a link.', { cause: error });
    }
  }

  async getPolicyOptions(): Promise<ApplicationPolicyOption[]> {
    try {
      const policies = await this.cloudflare.getAllAccessPolicies();
      return policies.map(({ id, name, decision }) => ({ id, name: name || id, decision }))
        .sort((a, b) => a.name.localeCompare(b.name));
    } catch (error) {
      throw new BadGatewayException('Could not load reusable Access policies from Cloudflare. Try again.', { cause: error });
    }
  }

  async getLoginMethodOptions() {
    return this.cloudflare.getAllAccessIdentityProviders().catch((error) => {
      throw new BadGatewayException('Could not load login methods from Cloudflare.', { cause: error });
    });
  }

  async getAccessLoginMethods(id: string) {
    if (!/^[\w-]{1,64}$/.test(id)) throw new BadRequestException('Choose a valid Cloudflare Access application.');
    const selected = await this.cloudflare.getAccessApp(id).catch((error) => {
      throw new BadGatewayException('Could not read login methods from Cloudflare.', { cause: error });
    });
    if (!selected.success || selected.result?.id !== id) throw new BadGatewayException('Could not read login methods from Cloudflare.');
    return readLoginMethods(selected.result);
  }

  async getAccessPolicySettings(id: string) {
    return readApplicationPolicySettings(this.cloudflare, id);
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
    if (data.policy !== undefined && data.policySet !== undefined) throw new BadRequestException('Choose one Access policy configuration.');
    const provisionAccess = data.createAccess === true || data.policy !== undefined || (!data.accessAppId && data.policySet !== undefined);
    if (data.accessAppId && provisionAccess) throw new BadRequestException('Choose an existing Access app or create a new one.');
    if (data.accessDestination !== undefined && (!provisionAccess || typeof data.accessDestination !== 'string')) {
      throw new BadRequestException('Enter an Access destination when creating an Access application.');
    }
    const assignments = newApplicationAssignments(destinationUrl, []);
    await assertApplicationAssignmentsAvailable(this.prisma, assignments);
    const existingAccessId = data.accessAppId;
    const accessPlan: AccessPlan = { id: existingAccessId };
    if (existingAccessId) {
      if (await this.prisma.application.findUnique({ where: { accessAppId: existingAccessId }, select: { id: true } })) {
        throw new ConflictException('That Cloudflare Access application is already linked to a CloudGate application.');
      }
      const selected = await this.cloudflare.getAccessApp(existingAccessId).catch((error) => {
        throw new BadGatewayException('CloudGate could not verify the selected Access application. Refresh the options or save without a link.', { cause: error });
      });
      if (!selected.success || selected.result?.id !== existingAccessId) {
        throw new BadRequestException('The selected Cloudflare Access application could not be found.');
      }
      accessPlan.previous = selected.result;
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
        const selected = await this.cloudflare.getAccessPolicy(policyId).catch((error) => {
          throw new BadGatewayException('Could not verify the selected Access policy. Refresh the policies and try again.', { cause: error });
        });
        if (!selected.success || selected.result?.id !== policyId) throw new BadRequestException('The selected Access policy could not be found.');
      }
      accessPlan.payload = {
        name, type: 'self_hosted', destinations: [destination], allow_authenticate_via_warp: true,
        app_launcher_visible: false, ...(policyId ? { policies: [{ id: policyId }] } : {}),
      };
    }
    const planned = await this.edit.planPolicies(accessPlan, data.policySet);
    const access = await this.edit.planLoginMethods(planned, data.loginMethods);
    const changes = this.edit.rollback.start(name);
    const previousGrants = access.payload?.policies && await this.grants.snapshot(access.id);
    let app: StoredApplication;
    try {
      const accessAppId = await this.edit.applyAccess(access, changes);
      const emails = previousGrants ? await this.grants.prepare(previousGrants, accessAppId, name) : [];
      app = await this.prisma.$transaction(async db => {
        await assertApplicationAssignmentsAvailable(db, assignments);
        const saved = await db.application.create({ data: {
          name, logoUrl: logoUrl || null, destinationUrl, destinationType: data.destinationType,
          exposureType: ApplicationExposureTypeEnum.LOCAL, accessAppId,
          managedResources: rememberResources(null, accessAppId && !existingAccessId ? [{ kind: 'access', id: accessAppId }] : []),
        } });
        await this.grants.enqueue(db, emails);
        await changes.commit(db);
        return saved;
      });
    } catch (error) {
      await changes.rollback(this.edit.rollback);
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
    if (data.exposureType === ApplicationExposureTypeEnum.LOCAL) {
      return this.edit.withApplicationChange(() => this.createLocal(data));
    }
    if (data.accessAppId !== undefined || data.createAccess !== undefined || data.accessDestination !== undefined) {
      throw new BadRequestException('These Access options apply to local applications.');
    }
    return this.toApplication(await this.edit.createPublished(data));
  }


  async update(id: string, data: UpdateApplicationData): Promise<Application> {
    return this.toApplication(await this.edit.update(id, data));
  }

}
