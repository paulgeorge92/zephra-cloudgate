import { BadRequestException } from '@nestjs/common';
import { columnLabels, defaultColumns, gatewayLogCell, optionalColumns, type GatewayLogColumn } from '../shared/gateway-log-columns';
import type { GatewayLogCategory, GatewayLogEvent, GatewayLogLabels } from '../shared/types';
import { gatewayLogPolicyId } from '../shared/gateway-log-policy-id';

export function gatewayExportColumns(category: GatewayLogCategory, raw: unknown): GatewayLogColumn[] {
  const defaults = defaultColumns[category];
  if (raw === undefined) return defaults;
  const allowed = [...defaults, ...optionalColumns[category]];
  if (typeof raw !== 'string' || raw.length > 256) throw new BadRequestException('Invalid Gateway export columns.');
  const columns = raw.split(',') as GatewayLogColumn[];
  if (new Set(columns).size !== columns.length || columns.some(column => !allowed.includes(column))) {
    throw new BadRequestException('Invalid Gateway export columns.');
  }
  return columns;
}

function csvCell(value: string | number | null) {
  if (typeof value === 'number' || value === null) return value ?? '';
  const text = value.replaceAll('\0', '');
  // Quoting delimits fields but spreadsheet apps can still evaluate a quoted formula.
  const safe = /^[\t\r\n]|^\s*[=+\-@＝＋－＠]/u.test(text) ? "'" + text : text;
  return '"' + safe.replaceAll('"', '""') + '"';
}

export function gatewayEventsCsv(events: GatewayLogEvent[], columns: GatewayLogColumn[], labels: GatewayLogLabels) {
  const names = {
    policies: new Map(labels.policies.map(({ id, name }) => [gatewayLogPolicyId(id), name])),
    devices: new Map(labels.devices.map(({ id, name }) => [id.toLowerCase(), name])),
  };
  const lines = [columns.map(column => csvCell(columnLabels[column])).join(',')];
  for (const event of events) lines.push(columns.map(column => csvCell(gatewayLogCell(column, event, names))).join(','));
  return Buffer.from('\uFEFF' + lines.join('\r\n') + '\r\n', 'utf8');
}
