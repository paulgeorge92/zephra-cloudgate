import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PrismaService } from '../prisma.service';
import type { CloudflareService } from '../cloudflare/cloudflare.service';
import { SetupService } from './setup.service';

test('setup status distinguishes a fresh install, an existing admin, and completed setup', async () => {
  for (const [setupComplete, adminExists] of [[false, false], [false, true], [true, true]]) {
    const prisma = {
      configuration: { findFirst: async () => setupComplete ? { value: 'cloudflare-verified-v1' } : null },
      localAdmin: {
        findUnique: async (query: unknown) => {
          assert.deepEqual(query, { where: { slot: 1 }, select: { id: true } });
          return adminExists ? { id: 'admin-id' } : null;
        },
      },
    } as unknown as PrismaService;
    const service = new SetupService(prisma, {} as CloudflareService);
    assert.deepEqual(await service.getSetupStatus(), { setupComplete, adminExists });
  }
});

