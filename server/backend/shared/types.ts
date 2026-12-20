/**
 * Shared data models and interfaces for Zephra CloudGate
 */


export type UserRole = 'ADMIN' | 'MEMBER' | 'GUEST' | 'CLOUDFLARE ADMIN';

export const gatewayLogTimeZone = 'Asia/Kolkata';
export const gatewayLogCategories = ['dns', 'network', 'http'] as const;
export type GatewayLogCategory = typeof gatewayLogCategories[number];
export const gatewayImportCategories = [...gatewayLogCategories, 'sessions'] as const;
export type GatewayImportCategory = typeof gatewayImportCategories[number];

export interface GatewayLogImportStatus {
  category: GatewayImportCategory;
  lastSuccessfulFetchAt: string | null;
  windowEnd: string | null;
  sourceChangedAt?: string;
}

export interface GatewayLogSchedule {
  expression: string;
  source: 'saved' | 'environment' | 'default';
  nextRunAt: string | null;
}

export interface GatewayLogManualRange { from: string; through: string }
export interface GatewayLogManualRangeLimits { earliestDate: string; latestDate: string; maxDays: number }

export type GatewayLogRun = {
  id: string;
  trigger: 'manual' | 'scheduled';
  startedAt: string;
  progress?: { total: number; completed: number; pending: number; failed: number; gaps: number;
    sourceRecords: string; storedRecords: string };
} & (
  | { status: 'running' | 'cancelling' }
  | { status: 'success' | 'partial' | 'failed' | 'cancelled'; message: string }
);

export const gatewayLogActions = ['Allow', 'Block', 'Bypass', 'Override', 'Safe Search', 'Authenticate', 'Audit SSH', 'Do not inspect', 'Isolate', 'Other'] as const;
export type GatewayLogAction = typeof gatewayLogActions[number];
export const gatewayLogRangeDays = [1, 7, 30, 90, 365] as const;
export type GatewayLogRangeDays = typeof gatewayLogRangeDays[number];
export type GatewayLogView = 'overview' | GatewayLogCategory;
export interface GatewayLogFilters {
  actions: GatewayLogAction[];
  email: string;
  deviceId?: string;
  policyId?: string;
  target?: string;
  userId?: string;
}

export type GatewayLogGroupMode = 'hostname' | 'domain';
export interface GatewayLogGroup {
  key: string;
  count: number;
  blockedCount: number;
  latestAt: string;
}
export interface GatewayLogGroupPage {
  groups: GatewayLogGroup[];
  nextCursor: string | null;
}

export interface GatewayLogHistoryAttempt {
  category: GatewayImportCategory;
  from: string;
  to: string;
  attempts: number;
  status: 'queued' | 'running' | 'success' | 'pendingRetry' | 'skipped' | 'interrupted' | 'gap' | 'cancelled';
  startedAt: string | null;
  finishedAt: string | null;
  reason: string | null;
  sourceCountStart?: string | null;
  sourceCountEnd?: string | null;
  storedCount?: string | null;
  phase?: string | null;
  cursorAt?: string | null;
  lastActivityAt?: string | null;
  fetched?: number;
  inserted?: number;
  duplicates?: number;
  ignored?: number;
}

export interface GatewayLogHistoryRun {
  id: string;
  trigger: 'manual' | 'scheduled' | null;
  startedAt: string;
  finishedAt: string | null;
  status: 'running' | 'cancelling' | 'success' | 'partial' | 'failed' | 'interrupted' | 'cancelled';
  message: string | null;
  range: { from: string; to: string } | null;
  windows: GatewayLogHistoryAttempt[];
  deliveries: GatewayNotificationDeliveryStatus[];
}

export interface GatewayNotificationDeliveryStatus {
  channel: 'email' | 'telegram';
  status: 'PENDING' | 'SENDING' | 'SENT' | 'FAILED' | 'UNCERTAIN' | 'CANCELLED';
  failure: string | null;
}

export interface TelegramSettings {
  chatId: string;
  tokenConfigured: boolean;
}

export interface TelegramSettingsDraft {
  chatId: string;
  token?: string;
}

export interface GatewayLogHistoryPage {
  runs: GatewayLogHistoryRun[];
  nextCursor: string | null;
}

interface GatewayLogEventBase {
  id: string;
  observedAt: string;
  email: string | null;
  decision: GatewayLogAction;
  policyId: string | null;
  deviceId: string | null;
  country: string | null;
  policyName?: string | null;
  deviceName?: string | null;
}

export type GatewayLogEvent = GatewayLogEventBase & (
  | { category: 'dns'; name: string | null; queryType: string | null; protocol: string | null; responseCode: number | null }
  | { category: 'network'; hostname: string | null; protocol: string | null; detectedProtocol: string | null; destinationIp: string | null; destinationPort: number | null }
  | { category: 'http'; hostname: string | null; url: string | null; method: string | null; status: number | null; version: string | null }
);

export type GatewayLogDetailValue = string | number | boolean | null | GatewayLogDetailValue[] | { [key: string]: GatewayLogDetailValue };

export interface GatewayLogEventDetail {
  event: GatewayLogEvent;
  fields: Record<string, GatewayLogDetailValue>;
}

export interface GatewayLogLabels {
  policies: { id: string; name: string; global?: boolean }[];
  devices: { id: string; name: string }[];
}

export interface GatewayLogAnalyticsBucket {
  from: string;
  to: string;
  coverage: 'complete' | 'partial' | 'unknown';
  actions: Partial<Record<GatewayLogAction, number>>;
}

export interface GatewayLogCategoryAnalytics {
  category: GatewayLogCategory;
  total: number;
  buckets: GatewayLogAnalyticsBucket[];
}

export interface GatewayLogRanking {
  kind: 'target' | 'blockedTarget' | 'blockedUser' | 'device' | 'country' | 'policy' | 'uniqueHttpHosts';
  category: GatewayLogCategory;
  entries: { value: string; count: number }[];
}

export interface GatewayLogAnalytics {
  from: string;
  to: string;
  series: GatewayLogCategoryAnalytics[];
  rankings: GatewayLogRanking[];
}

export interface GatewaySessionUsage {
  from: string;
  to: string;
  coverage: 'complete' | 'partial' | 'unknown';
  completedSessions: number | null;
  ambiguousSessions: number;
  uploadBytes: string | null;
  downloadBytes: string | null;
  totalBytes: string | null;
  measuredUploadSessions: number;
  measuredDownloadSessions: number;
}

export interface BackgroundAnalytics {
  exactRange?: boolean;
  sourceChangedDuringQuery?: boolean;
  from: string;
  to: string;
  timeZone: 'Asia/Kolkata';
  status: 'published' | 'partial' | 'unavailable';
  publishedDays: number;
  requestedDays: number;
  sourceCoverage: Record<string, 'complete' | 'partial' | 'unknown'>;
  retentionTruncated: boolean;
  excludedSessionRows: string;
  latestPublishedAt: string | null;
  activeUsers: number;
  activeDevices: number;
  totals: { dataset: string; action: string; events: string; blocked: string; uploadBytes: string;
    downloadBytes: string; uploadKnown: string; downloadKnown: string; lastObservedAt: string | null }[];
  series: { granularity: 'hour' | 'day'; entries: { bucket: string; dataset: string; events: string;
    blocked: string; uploadBytes: string; downloadBytes: string }[] };
  measurements: { dataset: string; measure: string; sampleCount: string; sampleSum: string;
    sampleMin: string | null; sampleMax: string | null }[];
  ranking: { kind: string; entries: { dimensionKey: string; dataset: string; action: string; events: string;
    blocked: string; uploadBytes: string; downloadBytes: string; uploadKnown: string; downloadKnown: string;
    lastObservedAt: string | null }[] };
  filters: { userId: string | null; email: string | null; deviceId: string | null; dataset: string | null; action: string | null };
}

/** Published Analytics reads use decimal integer strings for counters and bytes. */
export interface AnalyticsReadinessQuery {
  preset?: string;
  start?: string;
  end?: string;
  userKey?: string;
  deviceKey?: string;
  dimension?: string;
  dataset?: string;
  metric?: string;
  sort?: string;
  action?: string;
  limit?: string;
  cursor?: string;
  context?: string;
  contextKey?: string;
  revision?: string;
  configuredOnly?: string;
}

export interface AnalyticsReadScope {
  from: string;
  to: string;
  timeZone: string;
  revision: string;
  status: 'published' | 'partial' | 'stale' | 'unavailable';
  sourceCoverage: Record<string, 'complete' | 'partial' | 'unknown'>;
  periodCoverage: { date: string; status: string; sources: Record<string, 'complete' | 'partial' | 'unknown'> }[];
  publishedDays: number;
  requestedDays: number;
  latestPublishedAt: string | null;
  lastImportAt: string | null;
  excludedSessionRows: string;
  retentionTruncated: boolean;
  filters: { userKey: string | null; deviceKey: string | null };
}

export interface AnalyticsAggregateValue {
  key: string;
  dataset: string;
  action: string;
  events: string;
  blocked: string;
  uploadBytes: string;
  downloadBytes: string;
  uploadKnown: string;
  downloadKnown: string;
  activeUsers: number;
  activeDevices: number;
  lastObservedAt: string | null;
}

export interface AnalyticsRankingResult {
  dimension: string;
  dataset: string;
  metric: string;
  sort: string;
  sortMeaning: string;
  context?: string;
  contextKey?: string;
  totalRows: number;
  denominator: AnalyticsAggregateValue;
  entries: (AnalyticsAggregateValue & { label: string; email?: string; logoUrl?: string | null; applicationId?: string; historical?: boolean; recordedLabel?: string })[];
  nextCursor: string | null;
}

export interface AnalyticsOverviewResult {
  scope: AnalyticsReadScope;
  totals: AnalyticsAggregateValue[];
  activeUsers: number | null;
  activeDevices: number | null;
  composition: AnalyticsAggregateValue[];
  series: { granularity: string; entries: AnalyticsAggregateValue[] };
  rankings: AnalyticsRankingResult[];
  applicationRankingScope: string;
  bandwidth: { eligibleSessions: string; knownUpload: string; knownDownload: string };
  protection: { dataset: string; blocked: string; knownOutcomes: string; unknownOutcomes: string; threatCategoryBlocks: string; unknownThreatEvidence: string }[];
}

export interface AnalyticsInternetResult {
  scope: AnalyticsReadScope;
  byteScope: 'exclusive-other-internet' | 'unsupported-context';
  bandwidth: AnalyticsAggregateValue | null;
  series: AnalyticsAggregateValue[];
  /** Recorded INTERNET route, independent of historically verified service attribution. */
  observedInternetRoute: { bandwidth: AnalyticsAggregateValue; series: AnalyticsAggregateValue[] } | null;
  rankings: AnalyticsRankingResult[];
  eventScope: 'all-gateway-event-incidence';
  heatmap: { weekday: number; hour: number; dataset: string; events: string }[];
  heatmapScope: 'unavailable-context' | 'all-gateway-event-incidence';
  unsupported: string[];
  context: string | null;
  contextKey: string | null;
}

export interface BackgroundAnalyticsStatus {
  counts: Record<string, number>;
  lastPublished: { reportDate: string; publishedRevision: string; publishedAt: string | null } | null;
  lastRun: { id: string; trigger: string; status: string; reportDate: string | null; startedAt: string; finishedAt: string | null; coreRows: number; dimensionRows: number; error: string | null } | null;
  pausedAt: string | null;
  backfillInitializedAt: string | null;
  running: boolean;
}

export interface GatewaySessionAnalytics extends GatewaySessionUsage {
  activeUsers: number;
  activeDevices: number;
  rankings: {
    dimension: string;
    entries: { value: string | null; sessions: number; uploadBytes: string | null; downloadBytes: string | null }[];
  }[];
  timings: { metric: string; measured: number; averageMs: number | null }[];
  series: { from: string; to: string; sessions: number; uploadBytes: string | null; downloadBytes: string | null }[];
}

export type GatewayLogAnalyticsPart = 'series' | 'rankings';

export interface GatewayLogTotals {
  from: string;
  to: string;
  categories: { category: GatewayLogCategory; total: number; blocked: number }[];
}

export interface GatewayLogEventPage {
  events: GatewayLogEvent[];
  nextCursor: string | null;
}

interface GatewayLogInsightPeriod {
  from: string;
  to: string;
}

export interface GatewayLogInsights {
  dns: (GatewayLogInsightPeriod & {
    blockedQueries: number;
    topNames: { name: string; queries: number }[];
  }) | null;
  http: (GatewayLogInsightPeriod & {
    users: { email: string; uniqueHosts: number }[];
    nextCursor: string | null;
  }) | null;
}

export enum ApplicationExposureTypeEnum {
  LOCAL = 'LOCAL',
  PUBLIC = 'PUBLIC',
  PUBLIC_WITH_ACCESS = 'PUBLIC_WITH_ACCESS',
  WARP = 'WARP'
}

export interface AccessPolicy {
  id: string;
  name: string;
  account_id: string;
  decision: string; // 'allow', 'deny', 'bypass', etc.
  app_count?: number;
  approval_groups?: {
    approvals_needed?: number;
    email_addresses?: string[];
    email_list_uuid?: string;
  }[];
  approval_required?: boolean;
  include?: AccessCondition[];
  exclude?: AccessCondition[];
  require?: AccessCondition[];
  created_at: string;
  updated_at: string;
  session_duration?: string;
  connection_rules?: {
    rdp?: {
      allowed_clipboard_local_to_remote_formats?: string[];
      allowed_clipboard_remote_to_local_formats?: string[];
    };
  };
  isolation_required?: boolean;
  purpose_justification_required?: boolean;
}

export type AccessPolicyDefinition = Pick<AccessPolicy, 'name' | 'decision' | 'include' | 'exclude' | 'require' |
  'session_duration' | 'approval_required' | 'approval_groups' | 'purpose_justification_required' | 'isolation_required'>;

export type ApplicationPolicySet = ({ mode: 'reusable'; policyIds: string[] } |
  { mode: 'inline'; policies: { id?: string; definition?: Partial<AccessPolicyDefinition> }[] }) &
  { revision?: string; confirmModeChange?: boolean };

export type ApplicationPolicySettings = {
  mode: 'none' | 'reusable' | 'inline';
  revision: string;
  policies: (AccessPolicyDefinition & { id: string; precedence?: number })[];
};

export interface AccessApp {
  id: string;
  created_at: string;
  custom_deny_url?: string;
  custom_non_identity_deny_url?: string;
  domain: string;
  logo_url: string;
  name: string;
  policies: AccessPolicy[];
  session_duration: string;
  type: string;
  updated_at: string;
}

export interface AccessCondition {
  [selector: string]: unknown;
  any_valid_service_token?: Record<string, never>;
  auth_context?: { id: string; ac_id: string; identity_provider_id: string };
  auth_method?: { auth_method: string };
  azureAD?: { id: string; identity_provider_id: string };
  certificate?: Record<string, never>;
  common_name?: { common_name: string };
  device_posture?: { integration_uid: string; account_id?: string };
  email_domain?: { domain: string };
  everyone_domain?: { domain: string };
  email?: { email: string };
  email_list?: { id: string };
  everyone?: Record<string, never>;
  external_evaluation?: { evaluate_url: string; keys_url: string };
  geo?: { country_code: string };
  group?: { id: string };
  'github-organization'?: { identity_provider_id: string; name: string; team?: string };
  github_team?: { identity_provider_id: string; name: string; team: string };
  gsuite_group?: { email: string; identity_provider_id: string };
  gsuite?: { email: string; identity_provider_id: string };
  login_method?: { id: string };
  ip_list?: { id: string };
  ip?: { ip: string };
  okta?: { identity_provider_id: string; name: string };
  saml_group?: { attribute_name: string; attribute_value: string; identity_provider_id: string };
  saml?: { attribute_name: string; attribute_value: string; identity_provider_id: string };
  oidc?: { claim_name: string; claim_value: string; identity_provider_id: string };
  service_token?: { token_id: string };
  service_token_tag?: { key: string; value: string };
  linked_app_token?: { app_uid: string };
  user_risk_score?: { user_risk_score: ('low' | 'medium' | 'high' | 'unscored')[] };
  cloudflare_account_member?: { account_id?: string };
}

export interface AccessSelectorOption {
  id: string;
  name: string;
}

export type ReferencedResourceKind = 'policy' | 'list';

export interface ResourceDeletionReference {
  id: string;
  name: string;
  type: 'access-app' | 'access-policy' | 'access-group' | 'access-mfa' | 'gateway-rule' | 'device-posture';
  zoneId?: string;
  zoneName?: string;
  application?: string;
  via?: string[];
}

export interface ResourceDeletionPreview {
  id: string;
  name: string;
  references: ResourceDeletionReference[];
  blocker?: string;
  confirmation?: string;
}

export interface ConfirmResourceDeletion {
  confirmation: string;
}

export interface HealthStatus {
  status: 'UNKNOWN' | 'ONLINE' | 'OFFLINE' | 'UNSUPPORTED';
  message: string;
  statusCode?: number;
}

export interface Application extends CreateApplicationData {
  deletionPending?: boolean;
  sharedPublicHostnames?: string[];
  id: string;
  createdAt: string;
  updatedAt: string;
  health: HealthStatus;
  tunnelIds?: string[];
}

export interface ApplicationCleanupItem {
  kind: 'dns' | 'ingress' | 'access' | 'policy' | 'private-ip' | 'private-hostname' | 'tunnel';
  id: string;
  name: string;
  reason?: string;
}

export interface ApplicationDeletionPreview {
  confirmation: string;
  remove: ApplicationCleanupItem[];
  keep: ApplicationCleanupItem[];
  completed: ApplicationCleanupItem[];
}

export interface ConfirmApplicationDeletion {
  confirmation: string;
  deleteDedicatedTunnel?: boolean;
}

export interface ApplicationPolicy {
  type: 'OPEN' | 'RESTRICTED';
  policyId?: string; // For RESTRICTED type, this will be the ID of the Cloudflare Access Policy
}

export interface AuthResponse {
  access_token: string;
  user: User;
}

export interface UpdateAdminProfileData {
  email?: string;
  password?: string;
  currentPassword: string;
}

export interface UpdateAdminProfileResult {
  user: User;
  signInRequired: boolean;
}

export interface CloudflareAccountContext {
  accountId: string;
}

export interface CloudflareConfigData {
  accountId: string;
  email: string;
  teamName?: string;
  globalApiKey?: string;
  apiToken?: string;
}

export interface SetupVerificationResult {
  credentials: { success: boolean; message: string };
  account: { success: boolean; message: string };
  accountName?: string;
}

export interface CreateApplicationData {
  policySet?: ApplicationPolicySet;
  loginMethods?: ApplicationLoginMethods;
  name: string;
  logoUrl?: string;
  publicUrl?: string[];
  destinationType: 'URI' | 'IP';
  destinationUrl: string;
  exposureType: ApplicationExposureTypeEnum;
  accessAppId?: string;
  createAccess?: boolean;
  accessDestination?: string;
  tunnelId?: string;
  policy?: ApplicationPolicy;
  zoneId?: string;
}

export type ApplicationLoginMethods = { mode: 'all' } | { mode: 'selected'; providerIds: string[]; instantAuth?: boolean };

export interface ApplicationIdentityProvider {
  id: string;
  name: string;
  type: string;
}

export interface ApplicationAccessOption {
  id: string;
  name: string;
  linked?: boolean;
}

export interface UpdateApplicationData extends Partial<CreateApplicationData> {
  expectedUpdatedAt?: string;
  accessMode?: 'keep' | 'unlink' | 'link' | 'configure';
  confirmRoutingChange?: boolean;
}

export interface ApplicationDnsRecord {
  hostname: string;
  ownership: 'OWNED' | 'SHARED' | 'UNVERIFIED';
  zoneId?: string;
  zoneName?: string;
  recordId?: string;
  target?: string;
  reason?: string;
  sharedWith?: { id: string; name: string }[];
}

export interface ApplicationDnsLookup {
  applicationId: string;
  updatedAt: string;
  records: ApplicationDnsRecord[];
}

export interface ApplicationDnsSource {
  zoneId: string;
  name: string;
  recordId: string;
}

export interface ApplicationDnsTarget {
  zoneId: string;
  name: string;
  tunnelId: string;
}

export interface ApplicationDnsRevision {
  applicationId: string;
  expectedUpdatedAt: string;
}

export type CreateApplicationDns = ApplicationDnsRevision & ApplicationDnsTarget;
export type UpdateApplicationDns = ApplicationDnsRevision & {
  source: ApplicationDnsSource;
  target: ApplicationDnsTarget;
  confirmRoutingChange: true;
};
export type DeleteApplicationDns = ApplicationDnsRevision & ApplicationDnsSource & { confirmRoutingChange: true };
export type ApplicationDnsChange = Omit<ApplicationDnsLookup, 'records'>;

export interface ApplicationPolicyOption {
  id: string;
  name: string;
  decision: string;
}

export interface CreateUserData {
  email: string;
  name: string;
  role: UserRole;
}

export interface CpuStats {
  usage: number;
  cores: number;
  model: string;
}

export interface DashboardSummary {
  applications: number;
  tunnels: number;
  users: number;
  devices: number;
}

export interface Device {
  id: string;
  active_registrations: number;
  last_seen_at?: string | null;
  name: string;
  client_version?: string;
  deleted_at?: string | null;
  device_type?: string;
  hardware_id?: string;
  user?: {
    id?: string;
    email?: string;
    name?: string;
  };
  mac_address?: string;
  manufacturer?: string;
  model: string;
  os_version?: string;
  os_version_extra?: string;
  public_ip?: string;
  profile?: DeviceProfileSummary;
  tags?: Record<string, string>;
}

export interface DeviceProfileSummary {
  id: string;
  name: string;
  default?: boolean;
  deleted?: boolean;
  updated_at?: string;
}

export interface DeviceDetail extends Device {
  created_at?: string;
  updated_at?: string;
  serial_number?: string;
  multiuser?: boolean;
  tags: Record<string, string>;
}

export interface DeviceInventoryResponse extends RequestResponse<Device[]> {
  nextCursor?: string;
}

export interface DeviceRegistration {
  id: string;
  status: 'active' | 'revoked' | 'deleted';
  registration_type?: string;
  profile?: DeviceProfileSummary;
  user?: Device['user'];
  created_at?: string;
  last_seen_at?: string;
  updated_at?: string;
  revoked_at?: string;
  deleted_at?: string;
  client_version?: string;
  tunnel_type?: string;
  virtual_ipv4?: string;
  virtual_ipv6?: string;
}

export interface DeviceTagChanges {
  before: Record<string, string>;
  after: Record<string, string>;
}

export interface DeviceAssignmentRequest {
  type: DeviceProfileType;
  profileId: string | null;
}

export interface DeviceAssignmentPreview extends DeviceAssignmentRequest {
  confirmation: string;
  tag: string;
  profileName?: string;
  precedence?: number;
  previousMatch?: string;
  proposedMatch?: string;
  higherPriority: { id: string; name: string; precedence: number }[];
  observedProfile?: DeviceProfileSummary;
}

export interface DeviceRevocationPreview {
  confirmation: string;
  deviceName: string;
  registrationId: string;
  user?: Device['user'];
  revokedAt?: string;
}

export type DeviceAction = 'revoke' | 'delete';

export interface DeviceActionPreview {
  deviceId: string;
  deviceName: string;
  registrations: Pick<DeviceRegistration, 'id' | 'status' | 'registration_type' | 'user'>[];
  confirmation?: string;
}

export interface DeviceNetworkAddress {
  address: string;
  organization?: string;
  asn?: number;
  location?: string;
}

export interface DeviceTelemetry {
  timestamp: string;
  status?: string;
  mode?: string;
  colo?: string;
  tunnelType?: string;
  version?: string;
  registrationId?: string;
  connectionType?: string;
  networkSsid?: string;
  wifiStrengthDbm?: number;
  handshakeLatencyMs?: number;
  estimatedLossPct?: number;
  upstreamRttMs?: number;
  downstreamRttMs?: number;
  alwaysOn?: boolean;
  switchLocked?: boolean;
  firewallEnabled?: boolean;
  cpuPct?: number;
  ramUsedPct?: number;
  ramAvailableKb?: number;
  diskUsagePct?: number;
  diskReadBps?: number;
  diskWriteBps?: number;
  batteryPct?: number;
  batteryCharging?: boolean;
  batteryCycles?: number;
  networkRcvdBps?: number;
  networkSentBps?: number;
  deviceAddresses: DeviceNetworkAddress[];
  gatewayAddresses: DeviceNetworkAddress[];
  ispAddresses: DeviceNetworkAddress[];
}

export interface DeviceHistoryPoint {
  timestamp: string;
  status?: string;
  mode?: string;
  connectionType?: string;
  tunnelType?: string;
  wifiStrengthDbm?: number;
  upstreamRttMs?: number;
  downstreamRttMs?: number;
}

export interface DeviceHistory {
  from: string;
  to: string;
  points: DeviceHistoryPoint[];
}

export interface DeviceSyntheticTest {
  id: string;
  name: string;
  kind: 'http' | 'traceroute';
  host?: string;
  interval?: string;
  enabled?: boolean;
  averageMs?: number;
  observedAt?: string;
  latestMs?: number;
}

export type DeviceProfileType = 'warp' | 'browser_extension';

export interface DeviceProfileSettings {
  name?: string;
  description?: string;
  enabled?: boolean;
  match?: string;
  precedence?: number;
  browser_extension_config?: { proxy_control: 'locked' | 'unlocked'; proxy_enabled: boolean };
  service_mode_v2?: { mode: string; port?: number };
  tunnel_protocol?: string;
  support_url?: string;
  auto_connect?: number;
  captive_portal?: number;
  lan_allow_minutes?: number;
  lan_allow_subnet_size?: number;
  allow_mode_switch?: boolean;
  allow_updates?: boolean;
  allowed_to_leave?: boolean;
  switch_locked?: boolean;
  uninstall_protection?: boolean;
  enable_device_credential_authentication?: boolean;
  disable_auto_fallback?: boolean;
  exclude_office_ips?: boolean;
  register_interface_ip_with_dns?: boolean;
  sccm_vpn_boundary_support?: boolean;
  enable_netbt?: boolean;
}

export interface DeviceProfile {
  id: string;
  cloudflareId?: string;
  name: string;
  type: DeviceProfileType;
  isDefault: boolean;
  revision: string;
  settings: DeviceProfileSettings;
}

export interface DeviceProfileInventory {
  profiles: DeviceProfile[];
  errors: { scope: 'default' | DeviceProfileType; message: string }[];
}

export type DeviceProfileRoute = ({ address: string; host?: never } | { host: string; address?: never }) & { description?: string };
export interface DeviceProfileFallbackDomain { suffix: string; dns_server?: string[]; description?: string }
export interface DeviceProfileRouting {
  mode: 'include' | 'exclude' | 'unknown';
  routes: DeviceProfileRoute[];
  fallbackDomains: DeviceProfileFallbackDomain[];
  revision: string;
}

export interface DeviceProfileRoutingChange {
  revision: string;
  mode: 'include' | 'exclude';
  routes: DeviceProfileRoute[];
}

export interface DeviceProfileFallbackChange {
  revision: string;
  domains: DeviceProfileFallbackDomain[];
}

export interface DeviceProfileRegistration {
  id: string;
  deviceId: string;
  deviceName: string;
  email?: string;
  lastSeen?: string;
}

export interface DeviceProfileDeletePreview {
  name: string;
  registrations: DeviceProfileRegistration[];
  references: { id: string; name: string; kind: 'deployment group' | 'DEX test' }[];
  confirmation?: string;
}

export interface ServerProfile {
  name: string;
  logoUrl?: string;
  website?: string;
  description?: string;
}

export type AppUpdatePhase = 'preparing' | 'stopping' | 'migrating' | 'switching' | 'verifying' | 'rolling_back' | 'completed' | 'failed' | 'recovery_required';

export interface AppUpdateJob {
  id: string;
  from: string;
  to: string;
  phase: AppUpdatePhase;
  message: string;
}

export interface AppUpdateStatus {
  currentVersion: string;
  latestRelease: { version: string; url: string; publishedAt: string | null } | null;
  check: 'current' | 'available' | 'unavailable';
  eligible: boolean;
  reason: string | null;
  job: AppUpdateJob | null;
}

export interface ServerLogoUploadResult extends ServerProfile {
  url: string;
}

export interface DiskStats {
  label: string;
  used: string;
  total: string;
  usedPercent: number;
  description: string;
}

export interface DevicePostureMatch {
  platform?: 'windows' | 'mac' | 'linux' | 'android' | 'ios' | 'chromeos';
}

export interface DevicePostureRule {
  id: string;
  name: string;
  description?: string;
  type: string;
  schedule?: string;
  expiration?: string;
  match?: DevicePostureMatch[];
  input?: Record<string, unknown>;
  enabled?: boolean;
}

export type DevicePostureChanges = Partial<Pick<DevicePostureRule, 'name' | 'description' | 'schedule' | 'expiration' | 'match' | 'input'>> & {
  removeInput?: string[];
};

export interface DevicePostureReview {
  rule: DevicePostureRule;
  references: ResourceDeletionReference[];
  confirmation: string;
}

export interface DevicePostureDraft {
  rule: DevicePostureRule;
  revision: string;
}

export interface FirewallVirtualNetwork {
  id: string;
  name: string;
}

export interface FirewallAppType {
  id: number;
  name: string;
  description?: string;
  created_at: string;
  application_type_id?: number;
}

export interface FirewallContentCategory {
  id: number;
  name: string;
  description: string;
  class: string;
  subcategories?: FirewallContentCategory[];
  beta?: boolean;
  deprecated?: boolean;
}

export interface FirewallPolicy {
  id: string;
  name: string;
  description?: string;
  action: string;
  type: 'NETWORK' | 'DNS' | 'HTTP';
  precedence: number;
  enabled: boolean;
  traffic: string;
  identity?: string;
  rule_settings?: FirewallRuleSettings;
  filters?: string[];
  device_posture?: string;
  schedule?: Record<string, string>;
  expiration?: { expires_at: string; duration?: number; expired?: boolean };
  revision?: string;
  created_at?: string;
  updated_at?: string;
}

export type CreateFirewallPolicyData = Pick<FirewallPolicy, 'name' | 'type' | 'action'> &
  Partial<Pick<FirewallPolicy, 'description' | 'precedence' | 'enabled' | 'traffic' | 'identity' | 'rule_settings'>>;

export interface FirewallPolicyChanges extends Partial<Pick<FirewallPolicy, 'name' | 'description' | 'action' | 'enabled' | 'traffic' | 'identity'>> {
  blockPage?: { enabled: boolean; url?: string };
  notificationsEnabled?: boolean;
}

export interface ChangeFirewallPolicy {
  revision: string;
  changes: FirewallPolicyChanges;
}

export interface MoveFirewallPolicy {
  id: string;
  anchorId: string;
  position: 'before' | 'after';
}

export interface FirewallPolicyOrderPreview {
  confirmation: string;
  order: { id: string; name: string; precedence: number }[];
  changes: { id: string; name: string; from: number; to: number }[];
}

export interface FirewallRuleSettings {
  dns_resolvers?: string[];
  check_subdomains?: boolean;
  add_headers?: Record<string, string>;
  remove_headers?: string[];
  biso_admin_controls?: {
    dcv?: boolean;
    disable_copy_paste?: boolean;
    disable_download?: boolean;
    disable_keyboard?: boolean;
    disable_printing?: boolean;
    disable_upload?: boolean;
  };
  l4_filters?: string[];
  override_host?: string;
  override_ips?: string[];
  block_page_enabled?: boolean; // New field
  block_page?: {
    // New field
    target_uri?: string;
    include_context?: boolean;
  };
  notification_settings?: {
    // New field
    enabled?: boolean;
    msg?: string;
  };
}

export interface FirewallRuleCondition {
  field: string;
  operator: string;
  value: any;
  logic?: 'and' | 'or';
}

export interface IngressRule {
  hostname?: string;
  service: string;
  path?: string;
  originRequest?: {
    noTLSVerify?: boolean;
    connectTimeout?: number;
  };
}

export interface TunnelHostnameChange {
  action: 'edit' | 'delete';
  rule: { hostname: string; service: string; path?: string };
  replacement?: { hostname: string; service: string };
}

export interface TunnelHostnamePreview {
  confirmation: string;
  removedRuleCount: number;
  applications: { id: string; name: string; otherHostnames: string[]; canDelete: boolean }[];
  accessApplications: { id: string; name: string; action: 'delete' | 'update' }[];
  dnsToRemove?: string;
  dnsToCreate?: string;
  hostnameRetained: boolean;
}

export interface ConfirmTunnelHostnameChange extends TunnelHostnameChange {
  confirmation: string;
  deleteApplicationIds: string[];
}

export interface LoginData {
  email: string;
  password: string;
}

export interface MemoryStats {
  total: number;
  used: number;
  free: number;
  usagePercent: number;
}

export interface NetworkStats {
  sampledAt: number | null;
  upload: string;
  download: string;
  uploadBps: number | null;
  downloadBps: number | null;
  interfaceName: string;
  interfaceAddress: {
    ipv4: string;
    ipv6: string | null;
  };
}

export interface R2Bucket {
  name: string;
  creation_date: string;
  storage_class?: string;
  location?: string;
}

export interface R2BucketURL {
  domain: string;
  isDevURL: boolean;
}

export interface R2BucketDeletePreview {
  empty: boolean;
}

export interface R2TransferOptions {
  multipart: boolean;
}

export interface R2MultipartStart {
  id: string;
  partSize: number;
}

export interface R2DownloadGrant {
  id: string;
}

export interface R2Object{
  key: string;
  name: string;
  size: number;
  last_modified: string;
  contentType: string;
  custom_metadata?: Record<string, string>;
}

export interface RequestResponse<T> {
  result?: T | null;
  success: boolean;
  message?: string;
  result_info?: {
    page: number;
    per_page: number;
    total_pages: number;
    total_count: number;
    count: number;
  };
}

export type ReusableListType = 'IP' | 'DOMAIN' | 'EMAIL' | 'URL' | 'SERIAL' | 'DEVICE' | 'CATEGORY' | 'LOCATION' | 'AAGUID';

export interface ReusableList {
  id: string;
  name: string;
  description?: string;
  type: ReusableListType;
  items?: ReusableListEntry[];
  created_at: string;
  updated_at: string;
  count?: number;
  item_count?: number;
}

export interface ReusableListEntry {
  value: string;
  description?: string;
  created_at: string;
}

export type ReusableListEntryInput = Pick<ReusableListEntry, 'value' | 'description'>;
export type ReusableListMetadata = Pick<ReusableList, 'name' | 'description'>;

export interface CreateReusableList extends ReusableListMetadata {
  type: ReusableListType;
  items?: ReusableListEntryInput[];
}

export interface ReusableListChange {
  append?: ReusableListEntryInput[];
  remove?: string[];
}

export interface ConfirmReusableListChange extends ReusableListChange {
  confirmation: string;
  acknowledgeReferences?: true;
}

export interface ReusableListChangePreview {
  confirmation: string;
  references: ResourceDeletionReference[];
  remainingCount: number;
}

export interface UserDeletionList {
  id: string;
  name: string;
}

export interface UserDeletionPolicy {
  id: string;
  name: string;
  scope: string;
  direct: boolean;
  lists: UserDeletionList[];
  blocker?: string;
}

export interface UserDeletionPreview {
  name: string;
  email: string;
  membership: boolean;
  lists: UserDeletionList[];
  policies: UserDeletionPolicy[];
  confirmation: string;
}

export type UserDeletionMode = 'cleanup' | 'user-only';

export interface ConfirmUserDeletion {
  confirmation: string;
  mode?: UserDeletionMode;
}

export interface SetupAdminData {
  email: string;
  name: string;
  password?: string;
}

export interface SetupStatus {
  setupComplete: boolean;
  adminExists: boolean;
}

export interface SmtpConfigData {
  host: string;
  port: number;
  username: string;
  password?: string;
  encryption: string;
  sender?: string;
}

export interface AccessGrantEmailStatus {
  id: string;
  applicationName: string;
  recipient: string;
  status: 'PENDING' | 'SENDING' | 'SENT' | 'FAILED' | 'UNCERTAIN' | 'CANCELLED';
  failure: string | null;
  createdAt: string;
}

export interface AccessGrantEmailHistory {
  emails: AccessGrantEmailStatus[];
  hasMore: boolean;
}

export const SYSTEM_STATS_INTERVAL_MS = 1000;

export interface SystemStats {
  sampledAt: number;
  cpu: CpuStats;
  memory: MemoryStats;
  network: NetworkStats;
  platform: string;
  uptime: number;
}

export type TunnelHealth = 'HEALTHY' | 'DEGRADED' | 'DOWN' | 'INACTIVE' | 'UNAVAILABLE';

export interface ServiceAlertSettings {
  applicationOrigins: boolean;
  cloudflareTunnels: boolean;
}

export interface Tunnel {
  id: string;
  cfTunnelId: string;
  name: string;
  status: 'CONNECTED' | 'DISCONNECTED';
  health: TunnelHealth;
  applicationCount?: number;
  routes?: string[];
  conns_active_at?: string | null;
  conns_inactive_at?: string | null;
  createdAt?: string;
  token?: string;
}

export interface TunnelDetail extends Omit<Tunnel, 'routes'> {
  cfOverview: any;
  routes: {
    id: string;
    network: string;
    tunnel_id: string;
    created_at: string;
  }[];
  config: {
    ingress: IngressRule[];
    'warp-routing'?: { enabled: boolean };
  };
}

export interface TunnelStatus {
  id: string;
  cfTunnelId: string;
  status: 'CONNECTED' | 'DISCONNECTED';
  connections: any[];
}

export type UpdateUserData = Partial<CreateUserData>;

export interface User {
  id: string;
  email: string;
  name?: string | null;
  role: UserRole;
  cloudflareId?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface Notification {
  id: string;
  title: string;
  message: string;
  type?: string;
  userId?: string | null;
  read: boolean;
  metadata?: any;
  createdAt: string;
}

export interface WeatherLocation {
  provider: 'open-meteo';
  id: number;
  name: string;
  region: string | null;
  country: string | null;
  countryCode: string | null;
  latitude: number;
  longitude: number;
  timezone: string | null;
}

export interface WeatherStats {
  temperature: number;
  feelsLike: number | null;
  humidity: number | null;
  uvIndex: number | null;
  windSpeed: number | null;
  weatherCode: number;
  observedAt: string;
}

export type DashboardWeather =
  | { status: 'unconfigured' }
  | { status: 'unavailable'; location: WeatherLocation }
  | { status: 'current' | 'stale'; location: WeatherLocation; weather: WeatherStats };
export interface ApplicationRecovery {
  id: string;
  applicationName: string;
  failure: string | null;
  steps: { label: string; restored: boolean }[];
}
