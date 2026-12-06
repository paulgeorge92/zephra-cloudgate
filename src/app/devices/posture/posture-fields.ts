export const platforms = [
  { value: 'windows', label: 'Windows' }, { value: 'mac', label: 'macOS' }, { value: 'linux', label: 'Linux' },
  { value: 'android', label: 'Android' }, { value: 'ios', label: 'iOS' }, { value: 'chromeos', label: 'ChromeOS' },
] as const;

type Field = 'text' | 'number' | 'boolean' | 'json' | readonly string[];
const desktop = ['windows', 'mac', 'linux'];
const mobile = ['android', 'ios', 'chromeos'];
const operators = ['<', '<=', '>', '>=', '=='];
const compliance = ['compliant', 'noncompliant', 'unknown'];
const executable = { operating_system: desktop, path: 'text', sha256: 'text', thumbprint: 'text' } as const;
const inputFields: Record<string, Record<string, Field>> = {
  file: { ...executable, exists: 'boolean' },
  application: executable,
  sentinelone: executable,
  carbonblack: executable,
  firewall: { operating_system: ['windows', 'mac'], enabled: 'boolean' },
  disk_encryption: { requireAll: 'boolean', checkDisks: 'json' },
  os_version: { operating_system: [...desktop, ...mobile], version: 'text', operator: operators, os_version_extra: 'text', os_distro_name: 'text', os_distro_revision: 'text' },
  domain_joined: { operating_system: ['windows'], domain: 'text' },
  serial_number: { id: 'text' },
  unique_client_id: { id: 'text', operating_system: mobile },
  client_certificate: { certificate_id: 'text', cn: 'text' },
  client_certificate_v2: {
    certificate_id: 'text', operating_system: desktop, check_private_key: 'boolean', cn: 'text',
    extended_key_usage: 'json', locations: 'json', subject_alternative_names: 'json',
  },
  antivirus: { update_window_days: 'number' },
  workspace_one: { connection_id: 'text', compliance_status: compliance },
  intune: { connection_id: 'text', compliance_status: [...compliance, 'notapplicable', 'ingraceperiod', 'error', 'conflict', 'configmanager'] },
  crowdstrike_s2s: {
    connection_id: 'text', state: ['online', 'offline', 'unknown'], operator: operators, versionOperator: operators,
    os: 'text', version: 'text', last_seen: 'text', overall: 'text', sensor_config: 'text',
  },
  tanium_s2s: {
    connection_id: 'text', eid_last_seen: 'text', operator: operators, risk_level: ['low', 'medium', 'high', 'critical'],
    scoreOperator: operators, total_score: 'number',
  },
  kolide: { connection_id: 'text', auth_state: 'json', countOperator: operators, issue_count: 'text' },
  sentinelone_s2s: {
    connection_id: 'text', active_threats: 'number', infected: 'boolean', is_active: 'boolean', operator: operators,
    network_status: ['connected', 'disconnected', 'disconnecting', 'connecting'],
    operational_state: ['na', 'partially_disabled', 'auto_fully_disabled', 'fully_disabled', 'auto_partially_disabled', 'disabled_error', 'db_corruption'],
  },
  custom_s2s: { connection_id: 'text', operator: operators, score: 'number' },
};

const fieldLabels: Record<string, string> = {
  id: 'Reusable list ID', connection_id: 'Posture integration ID', operating_system: 'Operating system', certificate_id: 'Certificate ID',
  cn: 'Certificate common name', thumbprint: 'Certificate thumbprint', sha256: 'SHA-256 hash', requireAll: 'Require all disks',
  checkDisks: 'Disks to check', check_private_key: 'Require private key', enabled: 'Firewall enabled',
};

function label(value: string) {
  const text = value.replace(/([a-z])([A-Z])/g, '$1 $2').replaceAll('_', ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function postureTypeLabel(type: string) {
  return ({ os_version: 'OS version', warp: 'WARP', gateway: 'Gateway', client_certificate_v2: 'Client certificate v2' } as Record<string, string>)[type] ?? label(type);
}

export function postureFields(type: string, input: Record<string, unknown> = {}) {
  const known = Object.hasOwn(inputFields, type) ? inputFields[type] : {};
  return [...new Set([...Object.keys(known), ...Object.keys(input)])].map(key => {
    const initial = input[key];
    const kind: Field = Object.hasOwn(known, key) ? known[key] :
      typeof initial === 'string' ? 'text' : typeof initial === 'number' ? 'number' : typeof initial === 'boolean' ? 'boolean' : 'json';
    return { key, kind, label: (Object.hasOwn(fieldLabels, key) ? fieldLabels[key] : label(key)), initial };
  });
}
