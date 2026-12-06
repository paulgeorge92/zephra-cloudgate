import type { GatewayLogAnalytics } from '../shared/types';
import { formatGatewayLogTime } from '../shared/gateway-log-time';

const dayMs = 86_400_000;
const istOffsetMs = 330 * 60_000;
const labels = { dns: 'DNS queries', network: 'Network sessions', http: 'HTTP requests' };
const counts = new Intl.NumberFormat('en-IN');

export function gatewayWeekEnd(scheduledAt: Date) {
  return Math.floor((scheduledAt.getTime() + istOffsetMs) / dayMs) * dayMs - istOffsetMs;
}

export function formatGatewayWeek(data: GatewayLogAnalytics) {
  const lines = [
    `${formatGatewayLogTime(data.from)} through ${formatGatewayLogTime(data.to)} (end exclusive)`,
    'Totals reflect imported Gateway activity.',
  ];
  for (const series of data.series) {
    const blocked = series.buckets.reduce((sum, bucket) => sum + (bucket.actions.Block ?? 0), 0);
    const complete = series.buckets.filter(bucket => bucket.coverage === 'complete').length;
    const top = data.rankings.find(ranking => ranking.category === series.category && ranking.kind === 'target')?.entries.slice(0, 3) ?? [];
    lines.push('', `${labels[series.category]}: ${counts.format(series.total)} total, ${counts.format(blocked)} blocked.`);
    if (complete < series.buckets.length) lines.push(`Incomplete import coverage (${complete} of ${series.buckets.length} days fully imported).`);
    if (top.length) lines.push(`Top destinations: ${top.map(entry => `${entry.value} (${counts.format(entry.count)})`).join(', ')}.`);
  }
  return lines.join('\n');
}
