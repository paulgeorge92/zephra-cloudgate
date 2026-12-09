import { BadGatewayException, BadRequestException } from '@nestjs/common';
import type { CloudflareService } from '../cloudflare/cloudflare.service';
import type { CloudflareAccessApplication } from '../cloudflare/cloudflare.types';
import type { ApplicationLoginMethods } from '../shared/types';

const supportedTypes = new Set(['self_hosted', 'ssh', 'vnc', 'rdp']);
export const supportsLoginMethods = (app: Pick<CloudflareAccessApplication, 'type'>) => supportedTypes.has(app.type);

export function readLoginMethods(app: CloudflareAccessApplication): ApplicationLoginMethods | null {
  if (!supportsLoginMethods(app)) return null;
  return app.allowed_idps?.length
    ? { mode: 'selected', providerIds: app.allowed_idps, instantAuth: app.auto_redirect_to_identity === true }
    : { mode: 'all' };
}

export async function loginMethodsPayload(cloudflare: CloudflareService, input: ApplicationLoginMethods) {
  if (input?.mode === 'all') {
    if ('instantAuth' in input && input.instantAuth) throw new BadRequestException('Instant Auth requires exactly one login method.');
    return { allowed_idps: [], auto_redirect_to_identity: false };
  }
  if (input?.mode !== 'selected' || !Array.isArray(input.providerIds) || !input.providerIds.length ||
    input.providerIds.some(id => typeof id !== 'string' || !/^[\w-]{1,64}$/.test(id)) ||
    new Set(input.providerIds).size !== input.providerIds.length) {
    throw new BadRequestException('Choose all configured login methods or select at least one identity provider.');
  }
  if (input.instantAuth !== undefined && (typeof input.instantAuth !== 'boolean' || (input.instantAuth && input.providerIds.length !== 1))) {
    throw new BadRequestException('Instant Auth requires exactly one login method.');
  }
  const providers = await cloudflare.getAllAccessIdentityProviders().catch((error) => {
    throw new BadGatewayException('CloudGate could not verify the configured Cloudflare login methods.', { cause: error });
  });
  const available = new Set(providers.map(provider => provider.id));
  if (input.providerIds.some(id => !available.has(id))) {
    throw new BadRequestException('A selected login method is no longer configured in Cloudflare. Refresh the list and choose again.');
  }
  return { allowed_idps: input.providerIds, auto_redirect_to_identity: input.instantAuth === true };
}
