import type { GatewayLogAnalytics } from '../shared/types';
import { formatGatewayLogTime } from '../shared/gateway-log-time';

const dayMs = 86_400_000;
const istOffsetMs = 330 * 60_000;
const labels = { dns: 'DNS queries', network: 'Network sessions', http: 'HTTP requests' };
const counts = new Intl.NumberFormat('en-IN');

export function gatewayWeekEnd(scheduledAt: Date) {
  return Math.floor((scheduledAt.getTime() + istOffsetMs) / dayMs) * dayMs - istOffsetMs;
}

export function summarizeGatewayWeek(data: GatewayLogAnalytics) {
  return {
    from: data.from,
    to: data.to,
    categories: data.series.map(series => ({
      name: labels[series.category],
      total: series.total,
      blocked: series.buckets.reduce((sum, bucket) => sum + (bucket.actions.Block ?? 0), 0),
      complete: series.buckets.filter(bucket => bucket.coverage === 'complete').length,
      days: series.buckets.length,
      destinations: data.rankings.find(ranking => ranking.category === series.category && ranking.kind === 'target')?.entries
        .slice(0, 3).map(({ value, count }) => ({ value, count })) ?? [],
    })),
  };
}

export type GatewayWeekSummary = ReturnType<typeof summarizeGatewayWeek>;

export function formatGatewayWeek(data: GatewayWeekSummary) {
  const lines = [
    `${formatGatewayLogTime(data.from)} through ${formatGatewayLogTime(data.to)} (end exclusive)`,
    'Totals reflect imported Gateway activity.',
  ];
  for (const category of data.categories) {
    lines.push('', `${category.name}: ${counts.format(category.total)} total, ${counts.format(category.blocked)} blocked.`);
    if (category.complete < category.days) lines.push(`Incomplete import coverage (${category.complete} of ${category.days} days fully imported).`);
    if (category.destinations.length) lines.push(`Top destinations: ${category.destinations.map(entry => `${entry.value} (${counts.format(entry.count)})`).join(', ')}.`);
  }
  return lines.join('\n');
}
