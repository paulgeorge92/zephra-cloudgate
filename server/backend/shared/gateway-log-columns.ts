import { formatGatewayLogTime } from './gateway-log-time';
import { gatewayLogPolicyId } from './gateway-log-policy-id';
import type { GatewayLogCategory, GatewayLogEvent } from './types';

export const columnLabels = {
  time: 'Time (IST)', query: 'Query', action: 'Action', policy: 'Policy', email: 'Email', device: 'Device Name',
  destinationIp: 'Destination IP', destinationPort: 'Destination Port', sni: 'SNI', detectedProtocol: 'Detected Protocol',
  policyName: 'Policy Name', host: 'Host', url: 'URL', country: 'Source Country', queryType: 'Query Type', protocol: 'Protocol',
  responseCode: 'Response Code', transport: 'Transport', method: 'Method', status: 'HTTP Status', version: 'HTTP Version',
} as const;
export type GatewayLogColumn = keyof typeof columnLabels;
export const gatewayLogExportLimits = { days: 30, rows: 50_000 } as const;

export const defaultColumns: Record<GatewayLogCategory, GatewayLogColumn[]> = {
  dns: ['time', 'query', 'action', 'policy', 'email', 'device'],
  network: ['time', 'destinationIp', 'destinationPort', 'sni', 'detectedProtocol', 'action', 'policyName', 'email', 'device'],
  http: ['time', 'host', 'url', 'action', 'policy', 'email', 'device'],
};
export const optionalColumns: Record<GatewayLogCategory, GatewayLogColumn[]> = {
  dns: ['queryType', 'protocol', 'responseCode', 'country'],
  network: ['transport', 'country'],
  http: ['method', 'status', 'version', 'country'],
};

export interface LogNames {
  devices: ReadonlyMap<string, string>;
  policies: ReadonlyMap<string, string>;
  globalPolicies?: ReadonlySet<string>;
}

const countryNames = new Intl.DisplayNames(['en'], { type: 'region' });

export function countryName(value: string) {
  return /^[A-Z]{2}$/i.test(value) ? countryNames.of(value.toUpperCase()) ?? value : value;
}

export function gatewayLogCell(column: GatewayLogColumn, event: GatewayLogEvent, names: LogNames) {
  switch (column) {
    case 'time': return formatGatewayLogTime(event.observedAt, true);
    case 'action': return event.decision;
    case 'policy':
    case 'policyName': return event.policyName ?? (event.policyId && (names.policies.get(gatewayLogPolicyId(event.policyId)) ?? 'Unknown policy'));
    case 'email': return event.email;
    case 'device': return event.deviceName ?? (event.deviceId && (names.devices.get(event.deviceId.toLowerCase()) ?? event.deviceId));
    case 'country': return event.country && countryName(event.country);
    case 'query': return event.category === 'dns' ? event.name : null;
    case 'queryType': return event.category === 'dns' ? event.queryType : null;
    case 'responseCode': return event.category === 'dns' ? event.responseCode : null;
    case 'protocol': return event.category === 'dns' ? event.protocol : null;
    case 'destinationIp': return event.category === 'network' ? event.destinationIp : null;
    case 'destinationPort': return event.category === 'network' ? event.destinationPort || null : null;
    case 'detectedProtocol': return event.category === 'network' ? event.detectedProtocol : null;
    case 'transport': return event.category === 'network' ? event.protocol : null;
    case 'sni': return event.category === 'network' ? event.hostname : null;
    case 'host': return event.category === 'http' ? event.hostname : null;
    case 'method': return event.category === 'http' ? event.method : null;
    case 'status': return event.category === 'http' ? event.status : null;
    case 'version': return event.category === 'http' ? event.version : null;
    case 'url': return event.category === 'http' ? event.url : null;
  }
}
