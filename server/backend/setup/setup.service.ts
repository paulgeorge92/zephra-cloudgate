import { Injectable, BadRequestException, ConflictException, PayloadTooLargeException } from '@nestjs/common';
import { isIP } from 'node:net';
import { PrismaService } from '../prisma.service';
import { encrypt, decrypt } from '../utils/crypto.util';
import { CloudflareConfigData, SmtpConfigData, ServerProfile, SetupVerificationResult, RequestResponse } from '../shared/types';
import { CloudflareService } from '../cloudflare/cloudflare.service';
import { normalizeServerLogoUrl, SERVER_LOGO_MAX_BYTES, serverLogoFilename } from '../shared/server-branding';
import { createServerLogoStorage } from './server-logo';
import { mailAddress } from '../mail/mail-address';
import { logServerError, protectError } from '../shared/server-logging';

const CONFIG_KEYS = {
  CF_ACCOUNT_ID: 'cf_account_id',
  CF_EMAIL: 'cf_email',
  CF_GLOBAL_API_KEY: 'cf_global_api_key',
  CF_API_TOKEN: 'cf_api_token',
  CF_TEAM_NAME: 'cf_team_name',
  SETUP_COMPLETE: 'setup_complete',
  SMTP_HOST: 'smtp_host',
  SMTP_PORT: 'smtp_port',
  SMTP_USER: 'smtp_user',
  SMTP_PASS: 'smtp_pass',
  SMTP_ENC: 'smtp_enc',
  SMTP_FROM: 'smtp_from',
  SERVER_PROFILE: 'server_profile'
} as const;

type ConfigKey = (typeof CONFIG_KEYS)[keyof typeof CONFIG_KEYS];
type ConfigStore = Pick<PrismaService, 'configuration'>;
const CLOUDFLARE_CREDENTIAL_KEYS = [CONFIG_KEYS.CF_EMAIL, CONFIG_KEYS.CF_ACCOUNT_ID, CONFIG_KEYS.CF_GLOBAL_API_KEY];
const SMTP_CONNECTION_KEYS = [CONFIG_KEYS.SMTP_HOST, CONFIG_KEYS.SMTP_PORT, CONFIG_KEYS.SMTP_USER, CONFIG_KEYS.SMTP_ENC, CONFIG_KEYS.SMTP_PASS];
const VERIFIED_SETUP = 'cloudflare-verified-v1';
const SERVER_PROFILE_FIELDS = ['name', 'logoUrl', 'website', 'description'] as const;

export interface AccountConfig {
  cf_account_id?: string;
  cf_email?: string;
  cf_global_api_key?: string;
  cf_api_token?: string;
  cf_team_name?: string;
  setup_complete?: number;
  smtp_host?: string;
  smtp_port?: number;
  smtp_user?: string;
  smtp_pass?: string;
  smtp_enc?: string;
  server_profile?: {
    name: string;
    logoUrl?: string;
    website?: string;
    description?: string;
  };
}

@Injectable()
export class SetupService {
  private legacyConfigChecked = false;
  private readonly logos = createServerLogoStorage();

  constructor(
    private prisma: PrismaService,
    private cloudflare: CloudflareService
  ) {}

  async isSetupComplete(): Promise<boolean> {
    const settings = await this.prisma.configuration.findFirst({
      where: { name: CONFIG_KEYS.SETUP_COMPLETE }
    });
    return settings?.value === VERIFIED_SETUP;
  }

  async getSetupStatus() {
    const [setupComplete, admin] = await Promise.all([
      this.isSetupComplete(),
      this.prisma.localAdmin.findUnique({ where: { slot: 1 }, select: { id: true } }),
    ]);
    return { setupComplete, adminExists: !!admin };
  }

  async completeSetup(): Promise<RequestResponse<SetupVerificationResult>> {
    const config = await this.getConfigEntries(CLOUDFLARE_CREDENTIAL_KEYS);
    const verification = await this.verifyCloudflareCredentials(config);
    if (!verification.success) return verification;

    return this.prisma.$transaction(async (db) => {
      const current = await this.readConfigEntries(CLOUDFLARE_CREDENTIAL_KEYS, db);
      if (CLOUDFLARE_CREDENTIAL_KEYS.some((key) => current[key] !== config[key])) {
        return { success: false, message: 'Cloudflare credentials changed during verification. Verify them again.' };
      }
      await this.setConfigValue(CONFIG_KEYS.SETUP_COMPLETE, VERIFIED_SETUP, db);
      return verification;
    });
  }

  async resetDatabase(): Promise<boolean> {
    let resetStatus = false;
    const tables = await this.prisma.$queryRaw<Array<{ name: string }>>`
      SELECT name
      FROM sqlite_master
      WHERE type = 'table'
        AND name NOT LIKE 'sqlite_%'
    `;

    await this.prisma.$executeRawUnsafe('PRAGMA foreign_keys = OFF');
    try {
      for (const table of tables) {
        const safeTableName = table.name.replace(/"/g, '""');
        await this.prisma.$executeRawUnsafe(`DELETE FROM "${safeTableName}"`);
      }
      resetStatus = true;
    } catch (error) {
      logServerError('SetupService.resetDatabase', error);
    } finally {
      await this.prisma.$executeRawUnsafe('PRAGMA foreign_keys = ON');
    }
    return resetStatus;
  }

  async saveCloudflareConfig(data: CloudflareConfigData) {
    if (typeof data?.accountId !== 'string' || typeof data.email !== 'string' ||
        typeof data.globalApiKey !== 'string' || !data.globalApiKey.trim()) {
      throw new BadRequestException('Cloudflare Account ID, email, and Global API Key are required.');
    }

    await this.prisma.$transaction((db) => this.setConfigEntries({
      [CONFIG_KEYS.CF_ACCOUNT_ID]: data.accountId.trim(),
      [CONFIG_KEYS.CF_EMAIL]: data.email.trim(),
      [CONFIG_KEYS.CF_GLOBAL_API_KEY]: encrypt(data.globalApiKey!.trim()),
      [CONFIG_KEYS.CF_API_TOKEN]: encrypt(data.apiToken || ''),
      [CONFIG_KEYS.CF_TEAM_NAME]: data.teamName || ''
    }, db));

    return { success: true };
  }

  async getCloudflareConfig() {
    const config = await this.getConfigEntries([CONFIG_KEYS.CF_ACCOUNT_ID, CONFIG_KEYS.CF_EMAIL, CONFIG_KEYS.CF_TEAM_NAME, CONFIG_KEYS.CF_GLOBAL_API_KEY]);

    if (!config[CONFIG_KEYS.CF_ACCOUNT_ID] && !config[CONFIG_KEYS.CF_EMAIL] && !config[CONFIG_KEYS.CF_TEAM_NAME]) {
      return null;
    }

    return {
      accountId: config[CONFIG_KEYS.CF_ACCOUNT_ID],
      email: config[CONFIG_KEYS.CF_EMAIL],
      teamName: config[CONFIG_KEYS.CF_TEAM_NAME],
      globalApiKey: config[CONFIG_KEYS.CF_GLOBAL_API_KEY] ? decrypt(config[CONFIG_KEYS.CF_GLOBAL_API_KEY]!) : undefined
    };
  }

  async saveSmtpConfig(data: SmtpConfigData) {
    const { host, port, username, encryption, password, senderOverride } = validateSmtpConfig(data);
    if (!password && !await this.getConfigValue(CONFIG_KEYS.SMTP_PASS)) {
      throw new BadRequestException('SMTP password is required');
    }

    await this.prisma.$transaction(db => this.setConfigEntries({
      [CONFIG_KEYS.SMTP_HOST]: host,
      [CONFIG_KEYS.SMTP_PORT]: String(port),
      [CONFIG_KEYS.SMTP_USER]: username,
      [CONFIG_KEYS.SMTP_PASS]: password ? encrypt(password) : undefined,
      [CONFIG_KEYS.SMTP_ENC]: encryption,
      [CONFIG_KEYS.SMTP_FROM]: senderOverride,
    }, db));

    return { success: true };
  }

  async getSmtpConfig() {
    const config = await this.getConfigEntries([CONFIG_KEYS.SMTP_HOST, CONFIG_KEYS.SMTP_PORT, CONFIG_KEYS.SMTP_USER, CONFIG_KEYS.SMTP_ENC, CONFIG_KEYS.SMTP_FROM]);

    if (!config[CONFIG_KEYS.SMTP_HOST] && !config[CONFIG_KEYS.SMTP_USER] && !config[CONFIG_KEYS.SMTP_ENC]) {
      return null;
    }

    return {
      host: config[CONFIG_KEYS.SMTP_HOST] || '',
      port: Number(config[CONFIG_KEYS.SMTP_PORT] || 0),
      username: config[CONFIG_KEYS.SMTP_USER] || '',
      encryption: config[CONFIG_KEYS.SMTP_ENC] || '',
      sender: config[CONFIG_KEYS.SMTP_FROM] || '',
    };
  }

  async getSmtpDeliverySettings() {
    const config = await this.getConfigEntries([...SMTP_CONNECTION_KEYS, CONFIG_KEYS.SMTP_FROM]);
    const host = config[CONFIG_KEYS.SMTP_HOST];
    const port = Number(config[CONFIG_KEYS.SMTP_PORT]);
    const username = config[CONFIG_KEYS.SMTP_USER];
    const encryption = config[CONFIG_KEYS.SMTP_ENC];
    const encryptedPassword = config[CONFIG_KEYS.SMTP_PASS];
    const sender = mailAddress(config[CONFIG_KEYS.SMTP_FROM] || username);
    if (!host || !validSmtpHost(host) || !validSmtpPort(port) || !validSmtpEncryption(encryption) || !username || !encryptedPassword || !sender) return null;
    return { host, port, username, encryption, sender, encryptedPassword };
  }

  async getSmtpTestSettings(draft: SmtpConfigData) {
    const { host, port, username, encryption, sender, password } = validateSmtpConfig(draft);
    const settings = { host, port, username, encryption, sender };
    if (password) return { ...settings, encryptedPassword: encrypt(password) };

    const saved = await this.getConfigEntries(SMTP_CONNECTION_KEYS);
    const encryptedPassword = saved[CONFIG_KEYS.SMTP_PASS];
    if (!encryptedPassword || host.toLowerCase() !== saved[CONFIG_KEYS.SMTP_HOST]?.toLowerCase() ||
        port !== Number(saved[CONFIG_KEYS.SMTP_PORT]) || username !== saved[CONFIG_KEYS.SMTP_USER] ||
        encryption !== saved[CONFIG_KEYS.SMTP_ENC]) {
      throw new BadRequestException('Enter the SMTP password to test these connection settings.');
    }
    return { ...settings, encryptedPassword };
  }

  async saveServerProfile(data: unknown): Promise<ServerProfile> {
    return this.updateServerProfile(this.validateServerProfile(data));
  }

  async saveServerLogo(buffer: Buffer | undefined, profile: unknown) {
    if (!buffer?.length) throw new BadRequestException('Choose a logo image to upload.');
    if (buffer.length > SERVER_LOGO_MAX_BYTES) throw new PayloadTooLargeException('The logo must be 2 MiB or smaller.');

    let data: unknown = {};
    if (profile !== undefined) {
      try {
        if (typeof profile !== 'string') throw new Error();
        data = JSON.parse(profile);
      } catch {
        throw new BadRequestException('The server profile is invalid.');
      }
    }
    const updates = this.validateServerProfile(data);
    const url = await this.logos.write(buffer);
    let saved: ServerProfile;
    try {
      saved = await this.updateServerProfile(updates, url);
    } catch (error) {
      await this.logos.remove(url);
      throw error;
    }
    return { ...saved, url };
  }

  private validateServerProfile(data: unknown): Partial<ServerProfile> {
    if (typeof data !== 'object' || data === null || Array.isArray(data)) {
      throw new BadRequestException('The server profile is invalid.');
    }
    const updates: Partial<ServerProfile> = {};
    for (const field of SERVER_PROFILE_FIELDS) {
      const value = (data as Record<string, unknown>)[field];
      if (value === undefined) continue;
      if (typeof value !== 'string') throw new BadRequestException(`Invalid ${field} in the server profile.`);
      updates[field] = value;
    }
    return updates;
  }

  private async updateServerProfile(updates: Partial<ServerProfile>, uploadedUrl?: string): Promise<ServerProfile> {
    await this.ensureLegacyConfigMigrated();
    const { previousUrl, profile } = await this.prisma.$transaction(async (db) => {
      const entries = await this.readConfigEntries([CONFIG_KEYS.SERVER_PROFILE], db);
      const current = this.parseServerProfile(entries[CONFIG_KEYS.SERVER_PROFILE]);
      const previousUrl = current?.logoUrl;
      const profile = { name: '', ...current, ...updates };
      if (uploadedUrl !== undefined) {
        profile.logoUrl = uploadedUrl;
      } else if (updates.logoUrl !== undefined) {
        const url = normalizeServerLogoUrl(updates.logoUrl);
        if (url === undefined) throw new BadRequestException('Enter a valid logo URL or choose an image file.');
        if (serverLogoFilename(url) && url !== previousUrl) {
          throw new ConflictException('The server logo changed. Reload the profile and try again.');
        }
        profile.logoUrl = url;
      }
      await this.setConfigValue(CONFIG_KEYS.SERVER_PROFILE, JSON.stringify(profile), db);
      return { previousUrl, profile };
    });
    if (previousUrl !== profile.logoUrl) await this.logos.remove(previousUrl);
    return profile;
  }

  async getServerProfile() {
    return this.parseServerProfile(await this.getConfigValue(CONFIG_KEYS.SERVER_PROFILE));
  }

  private parseServerProfile(value?: string): ServerProfile | null {
    if (!value) return null;
    try {
      const parsed = JSON.parse(value) as Partial<ServerProfile> | null;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
      return {
        name: typeof parsed.name === 'string' ? parsed.name : '',
        logoUrl: typeof parsed.logoUrl === 'string' ? normalizeServerLogoUrl(parsed.logoUrl) || '' : '',
        website: typeof parsed.website === 'string' ? parsed.website : undefined,
        description: typeof parsed.description === 'string' ? parsed.description : undefined,
      };
    } catch (error) {
      logServerError('SetupService.parseServerProfile', protectError(error, [value]));
      return null;
    }
  }

  async verifySetup(): Promise<RequestResponse<SetupVerificationResult>> {
    return this.verifyCloudflareCredentials(await this.getConfigEntries(CLOUDFLARE_CREDENTIAL_KEYS));
  }

  private async verifyCloudflareCredentials(config: Record<string, string | undefined>): Promise<RequestResponse<SetupVerificationResult>> {
    let apiKey: string;
    try {
      apiKey = decrypt(config[CONFIG_KEYS.CF_GLOBAL_API_KEY] || '').trim();
    } catch (error) {
      logServerError('SetupService.verifyCloudflareCredentials', protectError(error, [config[CONFIG_KEYS.CF_GLOBAL_API_KEY]]),
        { provider: 'Cloudflare', stage: 'decrypt saved global key' });
      return {
        success: false,
        message: 'The saved Global API Key could not be read. Re-enter your Cloudflare credentials.'
      };
    }

    const result = await this.cloudflare.verifyCredentials(
      (config[CONFIG_KEYS.CF_EMAIL] || '').trim(),
      (config[CONFIG_KEYS.CF_ACCOUNT_ID] || '').trim(),
      apiKey,
    );
    const success = result.credentials.success && result.account.success;
    return { success, result, message: success ? undefined : 'Cloudflare verification failed. Fix the checks below and try again.' };
  }

  private async getConfigEntries(keys: ConfigKey[]): Promise<Record<string, string | undefined>> {
    await this.ensureLegacyConfigMigrated();
    return this.readConfigEntries(keys, this.prisma);
  }

  private async readConfigEntries(keys: ConfigKey[], db: ConfigStore): Promise<Record<string, string | undefined>> {
    const rows = await db.configuration.findMany({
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

  private async getConfigValue(key: ConfigKey): Promise<string | undefined> {
    const config = await this.getConfigEntries([key]);
    return config[key];
  }

  private async setConfigEntries(entries: Partial<Record<ConfigKey, string>>, db: ConfigStore = this.prisma): Promise<void> {
    for (const [name, value] of Object.entries(entries)) {
      if (typeof value === 'string') {
        await this.setConfigValue(name as ConfigKey, value, db);
      }
    }
  }

  private async setConfigValue(name: ConfigKey, value: string, db: ConfigStore = this.prisma): Promise<void> {
    const existing = await db.configuration.findMany({
      where: { name },
      select: { id: true },
      orderBy: { id: 'asc' }
    });
    if (existing.length === 0) {
      await db.configuration.create({
        data: { name, value }
      });
      return;
    }

    await db.configuration.update({
      where: { id: existing[0].id },
      data: { value }
    });

    if (existing.length > 1) {
      await db.configuration.deleteMany({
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

    const legacyConfig = JSON.parse(fs.readFileSync(configPath, 'utf-8')) as AccountConfig;
    const values: Partial<Record<ConfigKey, string>> = {};

    if (legacyConfig.cf_account_id) values[CONFIG_KEYS.CF_ACCOUNT_ID] = legacyConfig.cf_account_id;
    if (legacyConfig.cf_email) values[CONFIG_KEYS.CF_EMAIL] = legacyConfig.cf_email;
    if (legacyConfig.cf_global_api_key) values[CONFIG_KEYS.CF_GLOBAL_API_KEY] = legacyConfig.cf_global_api_key;
    if (legacyConfig.cf_api_token) values[CONFIG_KEYS.CF_API_TOKEN] = legacyConfig.cf_api_token;
    if (legacyConfig.cf_team_name) values[CONFIG_KEYS.CF_TEAM_NAME] = legacyConfig.cf_team_name;
    if (legacyConfig.setup_complete !== undefined) values[CONFIG_KEYS.SETUP_COMPLETE] = String(legacyConfig.setup_complete);
    if (legacyConfig.smtp_host) values[CONFIG_KEYS.SMTP_HOST] = legacyConfig.smtp_host;
    if (legacyConfig.smtp_port !== undefined) values[CONFIG_KEYS.SMTP_PORT] = String(legacyConfig.smtp_port);
    if (legacyConfig.smtp_user) values[CONFIG_KEYS.SMTP_USER] = legacyConfig.smtp_user;
    if (legacyConfig.smtp_pass) values[CONFIG_KEYS.SMTP_PASS] = legacyConfig.smtp_pass;
    if (legacyConfig.smtp_enc) values[CONFIG_KEYS.SMTP_ENC] = legacyConfig.smtp_enc;
    if (legacyConfig.server_profile) values[CONFIG_KEYS.SERVER_PROFILE] = JSON.stringify(legacyConfig.server_profile);

    await this.setConfigEntries(values);
  }
}

function validSmtpHost(host: string) {
  return !!isIP(host) || (host.length <= 253 && host.split('.').every(label =>
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label)));
}

function validSmtpPort(port: number) {
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

function validSmtpEncryption(mode: unknown): mode is 'SSL' | 'TLS' | 'NONE' {
  return mode === 'SSL' || mode === 'TLS' || mode === 'NONE';
}

function validateSmtpConfig(data: SmtpConfigData) {
  const host = typeof data?.host === 'string' ? data.host.trim() : '';
  const username = typeof data?.username === 'string' ? data.username.trim() : '';
  const senderOverride = typeof data?.sender === 'string' ? data.sender.trim() : '';
  if (!validSmtpHost(host) || !validSmtpPort(data?.port) || !validSmtpEncryption(data?.encryption) ||
      !username || /[\r\n\0]/.test(username)) {
    throw new BadRequestException('Enter a valid SMTP host, port, username, and encryption mode.');
  }
  const sender = mailAddress(senderOverride || username);
  if (!sender || (data.sender !== undefined && typeof data.sender !== 'string')) {
    throw new BadRequestException('Enter a valid SMTP sender email address.');
  }
  if (data.password !== undefined && typeof data.password !== 'string') throw new BadRequestException('Enter a valid SMTP password.');
  return { host, port: data.port, username, encryption: data.encryption, sender, senderOverride, password: data.password };
}
