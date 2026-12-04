import { BadGatewayException, BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { CloudflareService } from '../cloudflare/cloudflare.service';
import { CloudflareAccessApplication, CloudflareResponse } from '../cloudflare/cloudflare.types';
import { mergePolicyDefinition } from './access-policy-fields';
import { AccessGrantsService } from '../mail/access-grants.service';
import { policyJson } from '../applications/application-policy-set';

@Injectable()
export class PoliciesService {
  constructor(private readonly cloudflare: CloudflareService, private readonly grants: AccessGrantsService) {}

  async findAll(page?: number, per_page?: number) {
    return this.cloudflare.getAccessPolicies(page, per_page);
  }

  async findOne(id: string) {
    return this.cloudflare.getAccessPolicy(id);
  }

  async delete(id: string) {
    return this.cloudflare.deleteAccessPolicy(id);
  }

  async serviceTokenOptions() {
    return this.cloudflare.getAllAccessServiceTokens().catch(() => {
      throw new BadGatewayException('CloudGate could not read Access service tokens.');
    });
  }

  async update(id: string, body: { changes: unknown; expectedUpdatedAt?: string }) {
    if (!/^[\w-]{1,64}$/.test(id) || !body || (body.expectedUpdatedAt !== undefined && typeof body.expectedUpdatedAt !== 'string')) {
      throw new BadRequestException('Choose a valid Access policy.');
    }
    const current = await this.cloudflare.getAccessPolicy(id).catch(() => {
      throw new BadGatewayException('CloudGate could not read the current reusable Access policy.');
    });
    if (!current.success || current.result?.id !== id) throw new BadGatewayException('CloudGate could not read the current reusable Access policy.');
    if (body.expectedUpdatedAt !== undefined && current.result.updated_at !== body.expectedUpdatedAt) {
      throw new ConflictException('This Access policy changed. Reload the policy before saving.');
    }
    const payload = mergePolicyDefinition(body.changes, current.result);
    const fields = ['decision', 'include', 'exclude', 'require', 'approval_required', 'purpose_justification_required', 'mfa_config'] as const;
    const changed = fields.some(field => policyJson(payload[field]) !== policyJson(current.result[field]));
    const linked = changed ? await this.grants.snapshotLinked(id) : [];
    const result = await this.cloudflare.updateAccessPolicy(id, payload).catch(() => {
      throw new BadGatewayException('Cloudflare could not update the reusable Access policy.');
    });
    if (!result.success || result.result?.id !== id) throw new BadGatewayException('Cloudflare did not confirm the reusable policy update.');
    if (linked.length) await this.grants.queueLinked(linked);
    return result.result;
  }

  async getAppsUsingPolicy(id: string): Promise<CloudflareResponse<CloudflareAccessApplication[]>> {
    const apps = await this.cloudflare.getAllAccessApps().catch(() => {
      throw new BadGatewayException('CloudGate could not read applications using this policy.');
    });
    return { success: true, result: apps.filter(app => app.policies?.some(policy => policy.id === id)), errors: [], messages: [] };
  }
}
