import { gatewayLogTimeZone } from './types';

const options = {
  timeZone: gatewayLogTimeZone, day: 'numeric', month: 'short', year: 'numeric',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
} as const;
const indiaTime = new Intl.DateTimeFormat('en-IN', options);
const indiaTimeWithSeconds = new Intl.DateTimeFormat('en-IN', { ...options, second: '2-digit' });

export function formatGatewayLogTime(timestamp: string, includeSeconds = false) {
  const formatter = includeSeconds ? indiaTimeWithSeconds : indiaTime;
  return `${formatter.format(new Date(timestamp))} IST`;
}
