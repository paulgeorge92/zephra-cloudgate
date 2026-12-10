import type { PrismaService } from '../prisma.service';
import type { GatewayImportCategory, GatewayLogAnalyticsBucket } from '../shared/types';

type Bounds = { windowStart: Date; windowEnd: Date };

export function logWindowCoverage(from: number, to: number, windows: Bounds[]): GatewayLogAnalyticsBucket['coverage'] {
  let through = from;
  let overlaps = false;
  for (const { windowStart, windowEnd } of windows) {
    const start = windowStart.getTime();
    const end = windowEnd.getTime();
    if (start >= to) break;
    if (end <= through) continue;
    overlaps = true;
    if (start > through) return 'partial';
    through = end;
    if (through >= to) return 'complete';
  }
  return overlaps ? 'partial' : 'unknown';
}

export async function readExplorerCoverage(prisma: PrismaService, accountId: string, category: GatewayImportCategory, start: number, end: number) {
  const windows = await prisma.gatewayLogExplorerWindow.findMany({
    where: { accountId, category, kind: { not: 'replay' }, status: { in: ['SUCCESS', 'GAP'] },
      availableFromMs: { lt: BigInt(end) }, endMs: { gt: BigInt(start) } },
    orderBy: { availableFromMs: 'asc' }, select: { availableFromMs: true, endMs: true },
  });
  return windows.filter(({ availableFromMs, endMs }) => availableFromMs < endMs).map(({ availableFromMs, endMs }) =>
    ({ windowStart: new Date(Number(availableFromMs)), windowEnd: new Date(Number(endMs)) }));
}
