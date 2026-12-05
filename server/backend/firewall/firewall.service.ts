import { BadGatewayException, BadRequestException, Injectable } from '@nestjs/common';
import { CloudflareRequestError, CloudflareService } from '../cloudflare/cloudflare.service';
import { 
  FirewallPolicy, 
  CreateFirewallPolicyData,
  RequestResponse, 
  FirewallContentCategory, 
  FirewallAppType,
  FirewallVirtualNetwork,
} from '../shared/types';
import { CloudflareGatewayRule } from '../cloudflare/cloudflare.types';

@Injectable()
export class FirewallService {
  constructor(private readonly cloudflareService: CloudflareService) {}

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
    const response = await this.cloudflareService.createGatewayRule({
      name: data.name.trim(),
      description: data.description,
      action: data.action.trim().toLowerCase(),
      enabled: data.enabled ?? true,
      precedence: data.precedence,
      traffic: data.traffic ?? '',
      identity: data.identity,
      filters: this.mapTypeToFilters(type),
      rule_settings: data.rule_settings,
    }).catch((error: unknown) => {
      const detail = error instanceof CloudflareRequestError && error.detail;
      const message = detail ? `Cloudflare rejected the Gateway rule. ${detail}` : 'Cloudflare could not create the Gateway rule.';
      if (error instanceof CloudflareRequestError && (error.status === 400 || error.status === 422)) throw new BadRequestException(message);
      throw new BadGatewayException(message);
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
      await this.cloudflareService.deleteGatewayRule(id);
      return { success: true };
    } catch (error) {
      return {
        success: false,
        message: (error as Error).message,
      };
    }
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
      rule_settings: rule.rule_settings,
      filters: rule.filters,
      created_at: rule.created_at,
      updated_at: rule.updated_at,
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
