import { Controller, Get, Post, Delete, Body, Param } from '@nestjs/common';
import { FirewallService } from './firewall.service';
import { CreateFirewallPolicyData, FirewallPolicy, RequestResponse, FirewallContentCategory, FirewallAppType, FirewallVirtualNetwork } from '../shared/types';

@Controller('firewall/policies')
export class FirewallController {
  constructor(private readonly firewallService: FirewallService) {}

  @Get()
  async getPolicies(): Promise<RequestResponse<FirewallPolicy[]>> {
    return this.firewallService.getFirewallPolicies();
  }

  @Get('app_types')
  async getAppTypes(): Promise<RequestResponse<FirewallAppType[]>> {
    return this.firewallService.getAppTypes();
  }

  @Get('categories')
  async getCategories(): Promise<RequestResponse<FirewallContentCategory[]>> {
    return this.firewallService.getCategories();
  }

  @Get('virtual_networks')
  async getVirtualNetworks(): Promise<RequestResponse<FirewallVirtualNetwork[]>> {
    return this.firewallService.getVirtualNetworks();
  }

  @Get('ui_options')
  async getUiOptions(): Promise<RequestResponse<any>> {
    return this.firewallService.getUiOptions();
  }

  @Get('dlp/file_types')
  async getFileTypes(): Promise<RequestResponse<any>> {
    return this.firewallService.getFileTypes();
  }

  @Get(':id')
  async getPolicy(@Param('id') id: string): Promise<RequestResponse<FirewallPolicy>> {
    return this.firewallService.getFirewallPolicy(id);
  }

  @Post()
  async createPolicy(@Body() data: CreateFirewallPolicyData): Promise<RequestResponse<FirewallPolicy>> {
    return this.firewallService.createFirewallPolicy(data);
  }

  @Delete(':id')
  async deletePolicy(@Param('id') id: string): Promise<RequestResponse<null>> {
    return this.firewallService.deleteFirewallPolicy(id);
  }
}
