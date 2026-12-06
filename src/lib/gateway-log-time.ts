import { gatewayLogTimeZone } from '@shared/types';

const indiaTime = new Intl.DateTimeFormat('en-IN', {
  timeZone: gatewayLogTimeZone, day: 'numeric', month: 'short', year: 'numeric',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

export function formatGatewayLogTime(timestamp: string) {
  return `${indiaTime.format(new Date(timestamp))} IST`;
}
