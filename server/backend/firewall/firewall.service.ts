import { BadGatewayException, BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { CloudflareRequestError, CloudflareService } from '../cloudflare/cloudflare.service';
import { 
  FirewallPolicy, 
  CreateFirewallPolicyData,
  RequestResponse, 
  FirewallContentCategory, 
  FirewallAppType,
  FirewallVirtualNetwork,
  ChangeFirewallPolicy,
  FirewallPolicyChanges,
  FirewallPolicyOrderPreview,
  MoveFirewallPolicy,
} from '../shared/types';
import { CloudflareGatewayRule } from '../cloudflare/cloudflare.types';
import { firewallFingerprint, managedFilter, previewFirewallOrder } from './firewall-order';

@Injectable()
export class FirewallService {
  private writeQueue = Promise.resolve();

  constructor(private readonly cloudflareService: CloudflareService) {}

  private write<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.writeQueue.then(operation);
    this.writeQueue = result.then(() => undefined, () => undefined);
    return result;
  }

  async getFirewallPolicies(): Promise<RequestResponse<FirewallPolicy[]>> {
    try {
      const response = await this.cloudflareService.getGatewayRules();
      const rules = response.result || [];

      const policies: FirewallPolicy[] = rules.map(rule => this.mapToFirewallPolicy(rule));

      return {
        success: response.success,
        result: policies,
      };
    } catch (error) {
      return {
        success: false,
        message: (error as Error).message,
      };
    }
  }

  async getFirewallPolicy(id: string): Promise<RequestResponse<FirewallPolicy>> {
    try {
      const response = await this.cloudflareService.getGatewayRule(id);
      if (!response.result) {
        return { success: false, message: 'Policy not found' };
      }

      return {
        success: response.success,
        result: this.mapToFirewallPolicy(response.result),
      };
    } catch (error) {
      return {
        success: false,
        message: (error as Error).message,
      };
    }
  }

  async createFirewallPolicy(data: CreateFirewallPolicyData): Promise<RequestResponse<FirewallPolicy>> {
    if (typeof data?.name !== 'string' || !data.name.trim() || typeof data.action !== 'string' || !data.action.trim()) {
      throw new BadRequestException('Enter a Gateway rule name and action.');
    }
    const type = typeof data.type === 'string' ? data.type.toUpperCase() : data.type;
    if (type !== 'DNS' && type !== 'NETWORK' && type !== 'HTTP') throw new BadRequestException('Select a DNS, Network, or HTTP rule.');
    if ((data.traffic !== undefined && typeof data.traffic !== 'string') || (data.identity !== undefined && typeof data.identity !== 'string')) {
      throw new BadRequestException('Enter the traffic and identity conditions as Wirefilter expressions.');
    }
    const response = await this.write(() => this.cloudflareService.createGatewayRule({
      name: data.name.trim(),
      description: data.description,
      action: data.action.trim().toLowerCase(),
      enabled: data.enabled ?? true,
      precedence: data.precedence,
      traffic: data.traffic ?? '',
      identity: data.identity,
      filters: this.mapTypeToFilters(type),
      rule_settings: data.rule_settings,
    })).catch((error: unknown) => {
      const detail = error instanceof CloudflareRequestError && error.detail;
      const message = detail ? `Cloudflare rejected the Gateway rule. ${detail}` : 'Cloudflare could not create the Gateway rule.';
      if (error instanceof CloudflareRequestError && (error.status === 400 || error.status === 422)) throw new BadRequestException(message);
      throw new BadGatewayException(message, { cause: error });
    });
    const rule = response.result;
    if (!response.success || !rule?.id || typeof rule.action !== 'string') {
      throw new BadGatewayException('Cloudflare did not confirm creation of the Gateway rule.');
    }
    if ((data.traffic?.trim() && !rule.traffic?.trim()) || (data.identity?.trim() && !rule.identity?.trim())) {
      throw new BadGatewayException('Cloudflare created a rule but did not return all submitted conditions. Check the saved rule before retrying.');
    }
    return { success: true, result: this.mapToFirewallPolicy(rule) };
  }

  async deleteFirewallPolicy(id: string): Promise<RequestResponse<null>> {
    try {
      const response = await this.write(() => this.cloudflareService.deleteGatewayRule(id));
      return response.success ? { success: true, result: null } : { success: false, message: 'Cloudflare did not confirm deletion of the Gateway rule.' };
    } catch (error) {
      return {
        success: false,
        message: (error as Error).message,
      };
    }
  }

  updateFirewallPolicy(id: string, input: ChangeFirewallPolicy): Promise<RequestResponse<FirewallPolicy>> {
    return this.write(async () => {
      const live = await this.requireCurrentRule(id, input?.revision);
      const changes = this.validatedChanges(input.changes);
      if (!Object.keys(changes).length) return { success: true, result: this.mapToFirewallPolicy(live) };
      const payload = this.applyChanges(live, changes);
      const saved = await this.updateRule(live, payload);
      return { success: true, result: this.mapToFirewallPolicy(saved) };
    });
  }

  cloneFirewallPolicy(id: string, input: ChangeFirewallPolicy): Promise<RequestResponse<FirewallPolicy>> {
    return this.write(async () => {
      const live = await this.requireCurrentRule(id, input?.revision);
      const changes = this.validatedChanges(input.changes);
      if (!changes.name) throw new BadRequestException('Enter a name for the cloned Gateway rule.');
      const payload = this.applyChanges(live, changes);
      delete payload.precedence;
      payload.enabled = false;
      if (payload.expiration) {
        const { expires_at, duration } = payload.expiration;
        payload.expiration = { expires_at, duration };
      }
      const response = await this.cloudflareService.createGatewayRule(payload).catch(error => this.rethrowGatewayWrite(error));
      if (!response.success || !response.result?.id || response.result.id === live.id || !this.matchesWrite(response.result, payload)) {
        throw new BadGatewayException('Cloudflare did not confirm a new disabled rule. Check the Gateway list before retrying.');
      }
      return { success: true, result: this.mapToFirewallPolicy(response.result) };
    });
  }

  async previewFirewallMove(move: MoveFirewallPolicy): Promise<RequestResponse<FirewallPolicyOrderPreview>> {
    const rules = await this.rulesForOrder();
    return { success: true, result: previewFirewallOrder(rules, move) };
  }

  moveFirewallPolicy(move: MoveFirewallPolicy, confirmation: string): Promise<RequestResponse<FirewallPolicy[]>> {
    return this.write(async () => {
      const rules = await this.rulesForOrder();
      const plan = previewFirewallOrder(rules, move);
      if (plan.confirmation !== confirmation) {
        throw new ConflictException('The Gateway rule order changed. Review the updated order before confirming.');
      }
      const expected = new Map(rules.map(rule => [rule.id, rule]));
      const adjust = new Map(plan.changes.map(change => [change.id, change.to]));
      try {
        for (const change of plan.changes) {
          const live = await this.readRule(change.id);
          if (live.precedence !== change.from || this.revision(live) !== this.revision(expected.get(change.id)!)) {
            throw new ConflictException('A Gateway rule changed while this move was being saved.');
          }
          const saved = await this.updateRule(live, { ...this.writePayload(live), precedence: change.to });
          expected.set(change.id, saved);
        }
        const current = await this.rulesForOrder();
        const positions = new Map(current.map(rule => [rule.id, rule.precedence]));
        if (current.length !== rules.length || rules.some(rule => positions.get(rule.id) !== (adjust.get(rule.id!) ?? rule.precedence))) {
          throw new ConflictException('Cloudflare returned a different rule order.');
        }
        return { success: true, result: current.map(rule => this.mapToFirewallPolicy(rule)) };
      } catch (error) {
        const detail = error instanceof Error ? error.message : 'Cloudflare returned an error.';
        throw new ConflictException(`${detail} The move could not be verified. Review the current Cloudflare order before retrying.`);
      }
    });
  }

  private async rulesForOrder(): Promise<CloudflareGatewayRule[]> {
    const { success, result, result_info } = await this.cloudflareService.getGatewayRules()
      .catch((error) => { throw new BadGatewayException('Cloudflare could not load the Gateway rule order.', { cause: error }); });
    if (!success || !Array.isArray(result) || (result_info?.total_pages ?? 1) > 1 ||
      (result_info?.total_count ?? result.length) !== result.length) {
      throw new BadGatewayException('Cloudflare did not return a complete Gateway rule order.');
    }
    return result.filter(rule => !rule.deleted_at);
  }

  private async requireCurrentRule(id: string, revision: string | undefined) {
    if (typeof revision !== 'string' || !revision) throw new BadRequestException('Reload the Gateway rule before making changes.');
    const live = await this.readRule(id);
    if (!managedFilter(live)) throw new BadRequestException('CloudGate can manage DNS, Network, and HTTP Gateway rules.');
    if (revision !== this.revision(live)) throw new ConflictException('This Gateway rule was changed. Reload it and review the latest configuration.');
    return live;
  }

  private async readRule(id: string) {
    const { success, result } = await this.cloudflareService.getGatewayRule(id).catch((error: unknown) => {
      if (error instanceof CloudflareRequestError && error.status === 404) throw new NotFoundException('Gateway rule was removed.');
      throw new BadGatewayException('Cloudflare could not read the Gateway rule.', { cause: error });
    });
    if (!success) throw new BadGatewayException('Cloudflare could not read the Gateway rule.');
    if (result?.id !== id || result.deleted_at) throw new NotFoundException('Gateway rule was removed.');
    return result;
  }

  private async updateRule(live: CloudflareGatewayRule, payload: Partial<CloudflareGatewayRule>) {
    const { success, result } = await this.cloudflareService.updateGatewayRule(live.id!, payload)
      .catch(error => this.rethrowGatewayWrite(error));
    if (!success || !result || result.id !== live.id || !this.matchesWrite(result, payload)) {
      throw new BadGatewayException('Cloudflare did not confirm the expected Gateway rule. Refresh the rule to check the current configuration.');
    }
    return result;
  }

  private matchesWrite(result: CloudflareGatewayRule, payload: Partial<CloudflareGatewayRule>) {
    return result.enabled === payload.enabled && (payload.precedence === undefined || result.precedence === payload.precedence) &&
      result.name === payload.name && result.action === payload.action &&
      firewallFingerprint(result.filters ?? []) === firewallFingerprint(payload.filters ?? []) &&
      !!result.traffic?.trim() === !!payload.traffic?.trim() && !!result.identity?.trim() === !!payload.identity?.trim() &&
      (!payload.device_posture || result.device_posture?.trim() === payload.device_posture.trim()) &&
      (!payload.schedule || firewallFingerprint(result.schedule ?? {}) === firewallFingerprint(payload.schedule)) &&
      (!payload.expiration || result.expiration?.expires_at === payload.expiration.expires_at);
  }

  private rethrowGatewayWrite(error: unknown): never {
    const detail = error instanceof CloudflareRequestError ? error.detail : undefined;
    if (error instanceof CloudflareRequestError && (error.status === 400 || error.status === 422)) {
      throw new BadRequestException(detail || 'Cloudflare rejected the Gateway rule.');
    }
    throw new BadGatewayException(detail || 'Cloudflare could not save the Gateway rule.');
  }

  private revision(rule: CloudflareGatewayRule) {
    return firewallFingerprint([rule.id, rule.updated_at, this.writePayload(rule)]);
  }

  private writePayload(rule: CloudflareGatewayRule): Partial<CloudflareGatewayRule> {
    const { name, description, action, traffic, identity, enabled, precedence, filters, rule_settings, device_posture, schedule, expiration } = rule;
    return { name, description, action, traffic, identity, enabled, precedence, filters, rule_settings, device_posture, schedule, expiration };
  }

  private validatedChanges(input: FirewallPolicyChanges | undefined): FirewallPolicyChanges {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new BadRequestException('Enter the proposed Gateway rule changes.');
    const { name, description, action, traffic, identity, enabled, notificationsEnabled, blockPage } = input;
    if ((name !== undefined && (typeof name !== 'string' || !name.trim())) ||
      (action !== undefined && (typeof action !== 'string' || !/^[a-z0-9_]+$/i.test(action))) ||
      [description, traffic, identity].some(value => value !== undefined && typeof value !== 'string') ||
      [enabled, notificationsEnabled].some(value => value !== undefined && typeof value !== 'boolean') ||
      (blockPage !== undefined && (typeof blockPage?.enabled !== 'boolean' ||
        (blockPage.url !== undefined && typeof blockPage.url !== 'string')))) {
      throw new BadRequestException('Check the Gateway rule name, action, conditions, and settings.');
    }
    if ((traffic !== undefined && !traffic.trim()) || (identity !== undefined && !identity.trim())) {
      throw new BadRequestException('Enter a Wirefilter expression before replacing a Gateway condition.');
    }
    if (Object.keys(input).some(key => !['name', 'description', 'action', 'traffic', 'identity', 'enabled', 'notificationsEnabled', 'blockPage'].includes(key))) {
      throw new BadRequestException('This Gateway rule field cannot be changed here.');
    }
    return { ...input, ...(name !== undefined && { name: name.trim() }), ...(action !== undefined && { action: action.toLowerCase() }) };
  }

  private applyChanges(rule: CloudflareGatewayRule, changes: FirewallPolicyChanges): Partial<CloudflareGatewayRule> {
    const { blockPage, notificationsEnabled, ...fields } = changes;
    const payload = { ...this.writePayload(rule), ...fields };
    if (blockPage) {
      payload.rule_settings = { ...payload.rule_settings, block_page_enabled: blockPage.enabled,
        ...(blockPage.url !== undefined && { block_page: { ...payload.rule_settings?.block_page, target_uri: blockPage.url } }) };
    }
    if (notificationsEnabled !== undefined) {
      payload.rule_settings = { ...payload.rule_settings,
        notification_settings: { ...payload.rule_settings?.notification_settings, enabled: notificationsEnabled } };
    }
    return payload;
  }

  async getAppTypes(): Promise<RequestResponse<FirewallAppType[]>> {
    try {
      const response = await this.cloudflareService.getGatewayAppTypes();
      return {
        success: response.success,
        result: response.result,
      };
    } catch (error) {
      return {
        success: false,
        message: (error as Error).message,
      };
    }
  }

  async getCategories(): Promise<RequestResponse<FirewallContentCategory[]>> {
    try {
      const response = await this.cloudflareService.getContentCategories();
      return {
        success: response.success,
        result: response.result,
      };
    } catch (error) {
      return {
        success: false,
        message: (error as Error).message,
      };
    }
  }

  async getVirtualNetworks(): Promise<RequestResponse<FirewallVirtualNetwork[]>> {
    try {
      const networks = await this.cloudflareService.getAllVirtualNetworks();
      const result = networks.filter(network => !network.deleted_at && typeof network.name === 'string' && network.name.trim())
        .map(({ id, name }) => ({ id, name }));
      return { success: true, result };
    } catch {
      return { success: false, message: 'Cloudflare could not load the virtual network names.' };
    }
  }

  async getUiOptions(): Promise<RequestResponse<any>> {
    try {
      const response = await this.cloudflareService.getGatewayUiOptions();
      return {
        success: response.success,
        result: response.result,
      };
    } catch (error) {
      return {
        success: false,
        message: (error as Error).message,
      };
    }
  }

  async getFileTypes(): Promise<RequestResponse<any>> {
    try {
      const response = await this.cloudflareService.getDlpFileTypes();
      return {
        success: response.success,
        result: response.result,
      };
    } catch (error) {
      return {
        success: false,
        message: (error as Error).message,
      };
    }
  }

  private mapToFirewallPolicy(rule: CloudflareGatewayRule): FirewallPolicy {
    return {
      id: rule.id || '',
      name: rule.name,
      description: rule.description,
      action: rule.action.toUpperCase(),
      enabled: rule.enabled,
      traffic: rule.traffic,
      type: this.mapFiltersToType(rule.filters),
      identity: rule.identity,
      device_posture: rule.device_posture,
      schedule: rule.schedule,
      expiration: rule.expiration,
      rule_settings: rule.rule_settings,
      filters: rule.filters,
      created_at: rule.created_at,
      updated_at: rule.updated_at,
      revision: this.revision(rule),
      precedence: rule.precedence || 0,
    };
  }

  private mapFiltersToType(filters?: string[]): 'NETWORK' | 'DNS' | 'HTTP' {
    if (!filters || filters.length === 0) return 'NETWORK';
    if (filters.includes('dns')) return 'DNS';
    if (filters.includes('http')) return 'HTTP';
    return 'NETWORK';
  }

  private mapTypeToFilters(type?: string): string[] {
    switch (type?.toUpperCase()) {
      case 'DNS': return ['dns'];
      case 'HTTP': return ['http'];
      case 'NETWORK': return ['l4'];
      default: return ['l4'];
    }
  }
}
