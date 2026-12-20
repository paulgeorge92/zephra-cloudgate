import axios, { isAxiosError } from 'axios';
import { R2_BINARY_CONTENT_TYPE, R2_OBJECT_CONTENT_TYPE_HEADER } from '@shared/r2-objects';
import type { GatewayLogColumn } from '@shared/gateway-log-columns';
import type { AnalyticsReadinessQuery, AnalyticsOverviewResult, AnalyticsRankingResult, AnalyticsInternetResult } from '@shared/types';
import type { BackgroundAnalytics } from '@shared/types';
import type { AccessGrantEmailHistory } from '@shared/types';
import type { AppUpdateJob, AppUpdateStatus } from '@shared/types';
import type { DashboardWeather, WeatherLocation } from '@shared/types';
import type { ServiceAlertSettings, TelegramSettings, TelegramSettingsDraft } from '@shared/types';
import type { CloudflareAccountContext } from '@shared/types';
import type { R2BucketDeletePreview, R2DownloadGrant, R2MultipartStart, R2TransferOptions } from '@shared/types';
import type {
  GatewayLogAnalytics, GatewayLogAnalyticsPart, GatewayLogCategory, GatewayLogEventDetail, GatewayLogEventPage, GatewayLogFilters, GatewayLogGroupMode,
  GatewayLogGroupPage, GatewayLogHistoryPage, GatewayLogImportStatus, GatewayLogInsights, GatewayLogLabels, GatewayLogRangeDays,
  GatewayLogManualRange, GatewayLogManualRangeLimits, GatewayLogRun, GatewayLogSchedule, GatewayLogTotals, GatewayLogView, GatewaySessionUsage,
} from '@shared/types';
import type { ConfirmReusableListChange, CreateReusableList, ReusableListChange, ReusableListChangePreview, ReusableListMetadata } from '@shared/types';
import type { ApplicationDeletionPreview, ApplicationRecovery, ConfirmApplicationDeletion } from '@shared/types';
import type { AccessPolicy, AccessPolicyDefinition, AccessSelectorOption, ApplicationPolicySettings } from '@shared/types';
import type { ApplicationIdentityProvider, ApplicationLoginMethods } from '@shared/types';
import type { ApplicationDnsChange, ApplicationDnsLookup, CreateApplicationDns, DeleteApplicationDns, UpdateApplicationDns } from '@shared/types';
import type { ConfirmResourceDeletion, ReferencedResourceKind, ResourceDeletionPreview } from '@shared/types';
import type { ChangeFirewallPolicy, CreateFirewallPolicyData, FirewallPolicyOrderPreview, FirewallVirtualNetwork, MoveFirewallPolicy } from '@shared/types';
import type { ConfirmTunnelHostnameChange, TunnelHostnameChange, TunnelHostnamePreview } from '@shared/types';
import type { DeviceDetail, DeviceHistory, DeviceInventoryResponse, DeviceRegistration, DeviceSyntheticTest, DeviceTelemetry } from '@shared/types';
import type { DeviceAction, DeviceActionPreview, DeviceAssignmentPreview, DeviceAssignmentRequest, DevicePostureChanges, DevicePostureDraft, DevicePostureReview, DeviceRevocationPreview, DeviceTagChanges } from '@shared/types';
import type { DeviceProfile, DeviceProfileDeletePreview, DeviceProfileFallbackChange, DeviceProfileInventory, DeviceProfileRegistration, DeviceProfileRouting, DeviceProfileRoutingChange, DeviceProfileSettings, DeviceProfileType } from '@shared/types';
import { User, Application, DashboardSummary, SystemStats, Tunnel, TunnelDetail, FirewallPolicy, SetupStatus, ServerProfile, SetupAdminData, CloudflareConfigData, SmtpConfigData, CreateApplicationData, CreateUserData, UpdateUserData, IngressRule, AuthResponse, RequestResponse, AccessApp, DevicePostureRule, FirewallContentCategory, ReusableList, DiskStats, SetupVerificationResult, R2Object, R2Bucket, R2BucketURL } from '@shared/types';
import type { CloudflareAccessApplication, CloudflareResponse } from '@cloudflare';
import type { ApplicationAccessOption, ApplicationPolicyOption, ConfirmUserDeletion, ServerLogoUploadResult, UpdateAdminProfileData, UpdateAdminProfileResult, UpdateApplicationData, UserDeletionPreview } from '@shared/types';
const api = axios.create({
  headers: { 'Content-Type': 'application/json' }
});

// Attach JWT token to same-origin API requests.
if (typeof window !== 'undefined') {
  api.interceptors.request.use(async (config) => {
    const token = localStorage.getItem('auth_token');
    if (token) config.headers.Authorization = `Bearer ${token}`;
    return config;
  });

  api.interceptors.response.use(
    (res) => {
      // If the response follows the RequestResponse format
      if (res.data && typeof res.data === 'object' && 'success' in res.data && 'result' in res.data) {
        // If it's a paginated response (contains result_info), return the whole object
        // so the UI can access both .result and .result_info
        if (res.data.result_info) {
          return res;
        }
        // Otherwise, for simple results, return the data for easier use
        return { ...res, data: res.data };
      }
      return res;
    },
    (err) => {
      // Handle the standardized error format from the Exception Filter
      if (err.response?.status === 401 && err.config?.url !== '/api/v1/auth/login') {
        localStorage.removeItem('auth_token');
        window.location.href = '/';
      }
      // You could also log err.response.data.message here for debugging
      return Promise.reject(err);
    }
  );
}

export default api;

//#region Auth API requests
export const login = (email: string, password: string) => api.post<RequestResponse<AuthResponse>>('/api/v1/auth/login', { email, password });
export const setupAdmin = (data: SetupAdminData) => api.post<RequestResponse<AuthResponse>>('/api/v1/auth/setup', data);
export const getMe = (allowUnauthorized = false) => api.get<RequestResponse<User>>('/api/v1/auth/me',
  allowUnauthorized ? { validateStatus: (status) => status === 200 || status === 401 } : undefined);
export const updateAdminProfile = (data: UpdateAdminProfileData) =>
  api.patch<RequestResponse<UpdateAdminProfileResult>>('/api/v1/auth/me', data);
//#endregion

//#region Setup API requests
export const getSetupStatus = () => api.get<RequestResponse<SetupStatus>>('/api/v1/setup/status');
export const resetSetup = () => api.post<RequestResponse<void>>('/api/v1/setup/reset');
export const saveCloudflareConfig = (data: CloudflareConfigData) => api.post<void>('/api/v1/setup/cloudflare', data);
export const saveSmtpConfig = (data: SmtpConfigData) => api.post<void>('/api/v1/setup/smtp', data);
export const sendSmtpTest = (data: SmtpConfigData) => api.post<RequestResponse<{ recipient: string }>>('/api/v1/mail/test', data);
export const getAccessGrantEmails = (page: number) => api.get<RequestResponse<AccessGrantEmailHistory>>('/api/v1/mail/access-grants', { params: { page } });
export const retryAccessGrantEmail = (id: string, confirmUncertain: boolean) =>
  api.post<RequestResponse<{ id: string }>>(`/api/v1/mail/access-grants/${encodeURIComponent(id)}/retry`, { confirmUncertain });
export const saveServerProfile = (data: Partial<ServerProfile>, file?: File | null) => {
  if (!file) return api.post<RequestResponse<ServerProfile>>('/api/v1/setup/server', data);

  const formData = new FormData();
  formData.append('profile', JSON.stringify(data));
  formData.append('file', file);
  return api.post<RequestResponse<ServerLogoUploadResult>>('/api/v1/setup/upload-logo', formData, {
    headers: { 'Content-Type': 'multipart/form-data' }
  });
};
export const verifySetup = () => api.post<RequestResponse<SetupVerificationResult>>('/api/v1/setup/verify');
export const getCloudflareConfig = () => api.get<RequestResponse<CloudflareConfigData>>('/api/v1/setup/cloudflare');
export const getCloudflareAccount = (signal?: AbortSignal) =>
  api.get<RequestResponse<CloudflareAccountContext>>('/api/v1/cloudflare/account', { signal });
export const getSmtpConfig = () => api.get<RequestResponse<SmtpConfigData>>('/api/v1/setup/smtp');
export const getServerProfile = () => api.get<RequestResponse<ServerProfile>>('/api/v1/setup/server');

export const getAppUpdateStatus = (signal?: AbortSignal, refresh = false) =>
  api.get<RequestResponse<AppUpdateStatus>>('/api/v1/updates/status', { signal, timeout: 12_000, params: refresh ? { refresh: '1' } : undefined });
export const installAppUpdate = (version: string) =>
  api.post<RequestResponse<AppUpdateJob>>('/api/v1/updates/install', { version });
export const completeSetup = () => api.post<RequestResponse<SetupVerificationResult>>('/api/v1/setup/complete');
//#endregion

//#region Dashboard API requests
export const getDashboard = () => api.get<RequestResponse<DashboardSummary>>('/api/v1/dashboard');

//#region Analytics API requests
export const getAnalyticsOverview = (query: AnalyticsReadinessQuery, signal?: AbortSignal) =>
  api.get<RequestResponse<AnalyticsOverviewResult>>('/api/v1/analytics/overview', { params: query, signal });
export const getAnalyticsInternet = (query: AnalyticsReadinessQuery, signal?: AbortSignal) =>
  api.get<RequestResponse<AnalyticsInternetResult>>('/api/v1/analytics/internet', { params: query, signal });
export const getAnalyticsRanking = (query: AnalyticsReadinessQuery, signal?: AbortSignal) =>
  api.get<RequestResponse<AnalyticsRankingResult>>('/api/v1/analytics/rankings', { params: query, signal });
export const getAnalyticsEntities = (query: AnalyticsReadinessQuery, signal?: AbortSignal) =>
  api.get<RequestResponse<Record<string, unknown>>>('/api/v1/analytics/entities', { params: query, signal });
export const getAnalyticsDiagnostics = (query: AnalyticsReadinessQuery, signal?: AbortSignal) =>
  api.get<RequestResponse<Record<string, unknown>>>('/api/v1/analytics/diagnostics', { params: query, signal });
export const getAnalyticsSecurity = (query: AnalyticsReadinessQuery, signal?: AbortSignal) =>
  api.get<RequestResponse<Record<string, unknown>>>('/api/v1/analytics/security', { params: query, signal });
export const getAnalyticsDetail = (kind: string, key: string, query: AnalyticsReadinessQuery, signal?: AbortSignal) =>
  api.get<RequestResponse<Record<string, unknown>>>(`/api/v1/analytics/details/${encodeURIComponent(kind)}/${encodeURIComponent(key)}`, { params: query, signal });
//#endregion

export const getBackgroundAnalytics = (query: { start: string; end: string; kind?: string; dataset?: string;
  userId?: string; email?: string; deviceId?: string; action?: string; limit?: number }, signal?: AbortSignal) =>
  api.get<RequestResponse<BackgroundAnalytics>>('/api/v1/logs/background-analytics', { params: query, signal });
export const getExactBackgroundAnalytics = (query: { startAt: string; endAt: string; kind?: string; dataset?: string;
  userId?: string; email?: string; deviceId?: string; action?: string; limit?: number }, signal?: AbortSignal) =>
  api.get<RequestResponse<BackgroundAnalytics>>('/api/v1/logs/background-analytics/exact', { params: query, signal });
export const getBackgroundAnalyticsStatus = (signal?: AbortSignal) =>
  api.get<RequestResponse<import('@shared/types').BackgroundAnalyticsStatus>>('/api/v1/logs/analytics-status', { signal });
export const runBackgroundAnalytics = () =>
  api.post<RequestResponse<{ queued: number; accepted: boolean; reason: 'queued' | 'running' | 'paused' }>>('/api/v1/logs/analytics-run');
export const queueBackgroundAnalyticsRebuild = (start: string, end: string) =>
  api.post<RequestResponse<{ queued: number }>>('/api/v1/logs/analytics-rebuild', { start, end });
export const setBackgroundAnalyticsPaused = (paused: boolean) =>
  api.post<RequestResponse<{ paused: boolean }>>(`/api/v1/logs/analytics-${paused ? 'pause' : 'resume'}`);
export const getBackgroundAnalyticsObservations = (signal?: AbortSignal) =>
  api.get<RequestResponse<{ ruleId: string; severity: string; title: string; detail: string; computedAt: string }[]>>(
    '/api/v1/logs/analytics-observations', { signal });
export const getSystemStats = (signal?: AbortSignal) =>
  api.get<RequestResponse<SystemStats>>('/api/v1/dashboard/system', { signal });
export const getStorageStats = () => api.get<RequestResponse<DiskStats[]>>('/api/v1/dashboard/storage');
export const getWeather = (signal?: AbortSignal) =>
  api.get<RequestResponse<DashboardWeather>>('/api/v1/dashboard/weather', { signal });
export const getWeatherLocation = () => api.get<RequestResponse<WeatherLocation>>('/api/v1/dashboard/weather/location');
export const searchWeatherLocations = (q: string, signal?: AbortSignal) =>
  api.get<RequestResponse<WeatherLocation[]>>('/api/v1/dashboard/weather/locations', { params: { q }, signal });
export const saveWeatherLocation = (id: number) => api.put<RequestResponse<WeatherLocation>>('/api/v1/dashboard/weather/location', { id });

export const getGatewayLogImportStatus = (signal?: AbortSignal) =>
  api.get<RequestResponse<GatewayLogImportStatus[]>>('/api/v1/logs/import-status', { signal });
export const getGatewaySessionUsage = (days: GatewayLogRangeDays, until: number, signal: AbortSignal) =>
  api.get<RequestResponse<GatewaySessionUsage>>('/api/v1/logs/session-usage', { params: { days, until }, signal });
const gatewayFilterParams = (filters: GatewayLogFilters) => ({
  actions: filters.actions.length ? filters.actions.join(',') : undefined, email: filters.email || undefined,
  deviceId: filters.deviceId, policyId: filters.policyId, target: filters.target,
});
export const getGatewayLogEvents = (
  category: GatewayLogCategory, cursor: string | undefined, signal: AbortSignal, days: GatewayLogRangeDays, until: number,
  filters: GatewayLogFilters, group?: { mode: GatewayLogGroupMode; key: string },
) => api.get<RequestResponse<GatewayLogEventPage>>('/api/v1/logs/events', {
  params: { category, cursor, days, until, ...gatewayFilterParams(filters), grouping: group?.mode, group: group?.key }, signal,
});
export const getGatewayLogGroups = (
  category: GatewayLogCategory, grouping: GatewayLogGroupMode, cursor: string | undefined, signal: AbortSignal,
  days: GatewayLogRangeDays, until: number, filters: GatewayLogFilters,
) => api.get<RequestResponse<GatewayLogGroupPage>>('/api/v1/logs/groups', {
  params: { category, grouping, cursor, days, until, ...gatewayFilterParams(filters) }, signal,
});
export const exportGatewayLogEvents = (
  category: GatewayLogCategory, days: GatewayLogRangeDays, until: number, filters: GatewayLogFilters,
  columns: GatewayLogColumn[], group?: { mode: GatewayLogGroupMode; key: string },
) => api.get<string>('/api/v1/logs/export', {
  params: { category, days, until, ...gatewayFilterParams(filters), columns: columns.join(','), grouping: group?.mode, group: group?.key },
  headers: { Accept: 'text/csv' },
});
export const getGatewayLogHistory = (cursor: string | undefined, signal: AbortSignal) =>
  api.get<RequestResponse<GatewayLogHistoryPage>>('/api/v1/logs/import-history', { params: { cursor }, signal });
export const getGatewayLogEventDetail = (category: GatewayLogCategory, id: string, signal: AbortSignal) =>
  api.get<RequestResponse<GatewayLogEventDetail>>(`/api/v1/logs/events/${encodeURIComponent(id)}`, { params: { category }, signal });
export const getGatewayLogAnalytics = (
  view: GatewayLogView, part: GatewayLogAnalyticsPart, days: GatewayLogRangeDays, until: number, signal: AbortSignal, filters: GatewayLogFilters,
) => api.get<RequestResponse<GatewayLogAnalytics>>('/api/v1/logs/analytics', { params: { view, part, days, until, ...gatewayFilterParams(filters) }, signal });
export const getGatewayLogTotals = (days: GatewayLogRangeDays, until: number, signal: AbortSignal, filters: GatewayLogFilters) =>
  api.get<RequestResponse<GatewayLogTotals>>('/api/v1/logs/totals', { params: { days, until, ...gatewayFilterParams(filters) }, signal });
export const getGatewayLogLabels = (signal: AbortSignal) =>
  api.get<RequestResponse<GatewayLogLabels>>('/api/v1/logs/labels', { signal });
export const getGatewayLogInsights = (cursor: string | undefined, signal: AbortSignal) =>
  api.get<RequestResponse<GatewayLogInsights>>('/api/v1/logs/insights', { params: { cursor }, signal });
export const getGatewayLogSchedule = (signal?: AbortSignal) =>
  api.get<RequestResponse<GatewayLogSchedule>>('/api/v1/logs/schedule', { signal });
export const saveGatewayLogSchedule = (expression: string) =>
  api.patch<RequestResponse<GatewayLogSchedule>>('/api/v1/logs/schedule', { expression });
export const getGatewayLogRun = (signal?: AbortSignal) =>
  api.get<RequestResponse<GatewayLogRun | null>>('/api/v1/logs/import-run', { signal });
export const getGatewayLogManualRangeLimits = (signal?: AbortSignal) =>
  api.get<RequestResponse<GatewayLogManualRangeLimits>>('/api/v1/logs/import-range-limits', { signal });
export const startGatewayLogRun = (range?: GatewayLogManualRange) =>
  api.post<RequestResponse<{ started: boolean; run: GatewayLogRun | null }>>('/api/v1/logs/import-run', range ?? {});
export const cancelGatewayLogRun = (id: string) =>
  api.post<RequestResponse<GatewayLogRun>>(`/api/v1/logs/import-run/${encodeURIComponent(id)}/cancel`);

// Notifications API
export const getServiceAlertSettings = (signal?: AbortSignal) =>
  api.get<RequestResponse<ServiceAlertSettings>>('/api/v1/notifications/service-alerts', { signal });
export const saveServiceAlertSettings = (settings: ServiceAlertSettings) =>
  api.patch<RequestResponse<ServiceAlertSettings>>('/api/v1/notifications/service-alerts', settings);
export const getTelegramSettings = (signal?: AbortSignal) =>
  api.get<RequestResponse<TelegramSettings>>('/api/v1/notifications/telegram', { signal });
export const saveTelegramSettings = (draft: TelegramSettingsDraft) =>
  api.patch<RequestResponse<TelegramSettings>>('/api/v1/notifications/telegram', draft);
export const sendTelegramTest = (draft: TelegramSettingsDraft) =>
  api.post<RequestResponse<void>>('/api/v1/notifications/telegram/test', draft);
export const removeTelegramSettings = () =>
  api.delete<RequestResponse<TelegramSettings>>('/api/v1/notifications/telegram');
export const getUnreadNotifications = () => api.get<RequestResponse<any[]>>('/api/v1/notifications/unread');
export const markNotificationRead = (id: string) => api.post<RequestResponse<void>>('/api/v1/notifications/mark-read', { id });
export const createNotification = (data: { title: string; message: string; type?: string; userId?: string; metadata?: any }) => api.post<RequestResponse<any>>('/api/v1/notifications', data);

//#endregion

//#region Local Applications API requests
export const getApplications = (page?: number, per_page?: number) => api.get<RequestResponse<Application[]>>('/api/v1/applications', { params: { page, per_page } });
export const getApplication = (id: string) => api.get<RequestResponse<Application>>(`/api/v1/applications/${id}`);
export const getApplicationAccessOptions = () => api.get<RequestResponse<ApplicationAccessOption[]>>('/api/v1/applications/access-options');
export const getApplicationPolicyOptions = () => api.get<RequestResponse<ApplicationPolicyOption[]>>('/api/v1/applications/policy-options');
export const getApplicationPolicySettings = (accessAppId: string) =>
  api.get<RequestResponse<ApplicationPolicySettings>>(`/api/v1/applications/access-options/${encodeURIComponent(accessAppId)}/policies`);
export const getApplicationLoginMethodOptions = () => api.get<RequestResponse<ApplicationIdentityProvider[]>>('/api/v1/applications/login-method-options');
export const getAccessApplicationLoginMethods = (id: string) =>
  api.get<RequestResponse<ApplicationLoginMethods | null>>(`/api/v1/applications/access-options/${encodeURIComponent(id)}/login-methods`);
export const createApplication = (data: CreateApplicationData) => api.post<RequestResponse<Application>>('/api/v1/applications', data);
export const updateApplication = (id: string, data: UpdateApplicationData) => api.put<RequestResponse<Application>>(`/api/v1/applications/${id}`, data);
export const getApplicationRecovery = () => api.get<RequestResponse<ApplicationRecovery | null>>('/api/v1/applications/recovery');
export const retryApplicationRecovery = (id: string) =>
  api.post<RequestResponse<{ id: string }>>(`/api/v1/applications/recovery/${encodeURIComponent(id)}/retry`);
export const previewApplicationDeletion = (id: string, deleteDedicatedTunnel: boolean) =>
  api.get<RequestResponse<ApplicationDeletionPreview>>(`/api/v1/applications/${encodeURIComponent(id)}/deletion-preview`, { params: { deleteDedicatedTunnel } });
export const deleteApplication = (id: string, data: ConfirmApplicationDeletion) =>
  api.delete<RequestResponse<{ id: string }>>(`/api/v1/applications/${encodeURIComponent(id)}`, { data });
//#endregion

//#region Tunnel API requests
export const getTunnels = (page?: number, per_page?: number) => api.get<RequestResponse<Tunnel[]>>('/api/v1/tunnels', { params: { page, per_page } });
export const createTunnel = (name: string) => api.post<RequestResponse<Tunnel>>('/api/v1/tunnels', { name });
export const updateTunnel = (id: string, name: string) => api.post<RequestResponse<Tunnel>>(`/api/v1/tunnels/${id}`, { name });
export const getTunnelStatus = (id: string) => api.get<RequestResponse<{ status: string }>>(`/api/v1/tunnels/${id}/status`);
export const getTunnelToken = (id: string) => api.get<RequestResponse<{ token: string }>>(`/api/v1/tunnels/${id}/token`);
export const getTunnelDetail = (id: string) => api.get<RequestResponse<TunnelDetail>>(`/api/v1/tunnels/${id}/detail`);
export const getTunnel = (id: string, signal?: AbortSignal) =>
  api.get<RequestResponse<Tunnel>>(`/api/v1/tunnels/${encodeURIComponent(id)}`, { signal });
export const manageTunnelRoutes = (id: string, action: 'ADD' | 'DELETE', cidr?: string, routeId?: string) => api.post<void>(`/api/v1/tunnels/${id}/routes`, { action, cidr, routeId });
export const manageTunnelConfig = (id: string, ingressRules: IngressRule[]) => api.post<void>(`/api/v1/tunnels/${id}/config`, { ingressRules });
export const previewTunnelHostnameChange = (id: string, data: TunnelHostnameChange) =>
  api.post<RequestResponse<TunnelHostnamePreview>>(`/api/v1/tunnels/${id}/hostnames/preview`, data);
export const applyTunnelHostnameChange = (id: string, data: ConfirmTunnelHostnameChange) =>
  api.post<RequestResponse<{ changed: true }>>(`/api/v1/tunnels/${id}/hostnames`, data);
export const deleteTunnel = (id: string) => api.delete<void>(`/api/v1/tunnels/${id}`);
//#endregion

//#region Users API request
export const getUsers = (page?: number, per_page?: number, signal?: AbortSignal) =>
  api.get<RequestResponse<User[]>>('/api/v1/users', { params: { page, per_page }, signal });
export const createUser = (data: CreateUserData) => api.post<RequestResponse<User>>('/api/v1/users', data);
export const updateUser = (id: string, data: UpdateUserData) => api.put<RequestResponse<User>>(`/api/v1/users/${id}`, data);
export const getUserDeletionPreview = (id: string, signal?: AbortSignal) =>
  api.get<RequestResponse<UserDeletionPreview>>(`/api/v1/users/${id}/deletion-preview`, { signal });
export const deleteUser = (id: string, data: ConfirmUserDeletion) => api.delete<RequestResponse<void>>(`/api/v1/users/${id}`, { data });
//#endregion

//#region Devices & Profiles API requests
export const getDevices = (params?: { search?: string; cursor?: string; tag?: string }, signal?: AbortSignal) =>
  api.get<DeviceInventoryResponse>('/api/v1/devices', { params, signal });
const devicePath = (id: string) => `/api/v1/devices/${encodeURIComponent(id)}`;
export const getDevice = (id: string, signal?: AbortSignal) => api.get<RequestResponse<DeviceDetail>>(devicePath(id), { signal });
export const getDeviceTelemetry = (id: string, signal?: AbortSignal) => api.get<RequestResponse<DeviceTelemetry>>(`${devicePath(id)}/telemetry`, { signal });
export const getDeviceRegistrations = (id: string, signal?: AbortSignal) => api.get<RequestResponse<DeviceRegistration[]>>(`${devicePath(id)}/registrations`, { signal });
export const getDeviceHistory = (id: string, signal?: AbortSignal) => api.get<RequestResponse<DeviceHistory>>(`${devicePath(id)}/history`, { signal });
export const getDeviceSyntheticTests = (id: string, signal?: AbortSignal) => api.get<RequestResponse<DeviceSyntheticTest[]>>(`${devicePath(id)}/synthetic-tests`, { signal });
export const getDevicePostureRules = (signal?: AbortSignal) => api.get<RequestResponse<DevicePostureRule[]>>('/api/v1/devices/posture', { signal });
export const patchDeviceTags = (id: string, data: DeviceTagChanges) =>
  api.patch<RequestResponse<{ tags: Record<string, string> }>>(`${devicePath(id)}/tags`, data);
export const previewDeviceAssignment = (id: string, data: DeviceAssignmentRequest) =>
  api.post<RequestResponse<DeviceAssignmentPreview>>(`${devicePath(id)}/profile-assignment/review`, data);
export const changeDeviceAssignment = (id: string, data: DeviceAssignmentRequest & { confirmation: string }) =>
  api.patch<RequestResponse<{ tags: Record<string, string> }>>(`${devicePath(id)}/profile-assignment`, data);
const revocationPath = (id: string, registrationId: string) =>
  `${devicePath(id)}/registrations/${encodeURIComponent(registrationId)}/revocation`;
export const getRevocationReview = (id: string, registrationId: string, signal?: AbortSignal) =>
  api.get<RequestResponse<DeviceRevocationPreview>>(revocationPath(id, registrationId), { signal });
export const revokeDeviceRegistration = (id: string, registrationId: string, confirmation: string) =>
  api.post<RequestResponse<{ revokedAt: string }>>(revocationPath(id, registrationId), { confirmation });
const deviceActionPath = (id: string, action: DeviceAction) => `${devicePath(id)}/actions/${action}`;
export const getDeviceActionReview = (id: string, action: DeviceAction, signal?: AbortSignal) =>
  api.get<RequestResponse<DeviceActionPreview>>(deviceActionPath(id, action), { signal });
export const applyDeviceAction = (id: string, action: DeviceAction, confirmation: string) =>
  api.post<RequestResponse<{ id: string }>>(deviceActionPath(id, action), { confirmation });
const posturePath = (id: string) => `/api/v1/devices/posture/${encodeURIComponent(id)}`;
export const getDevicePosture = (id: string, signal?: AbortSignal) =>
  api.get<RequestResponse<DevicePostureDraft>>(posturePath(id), { signal });
export const reviewDevicePosture = (id: string, revision: string, changes: DevicePostureChanges) =>
  api.post<RequestResponse<DevicePostureReview>>(`${posturePath(id)}/review`, { revision, changes });
export const patchDevicePosture = (id: string, revision: string, changes: DevicePostureChanges, confirmation: string) =>
  api.patch<RequestResponse<DevicePostureDraft>>(posturePath(id), { revision, changes, confirmation });
const deviceProfilePath = (id: string) => `/api/v1/device-profiles/${encodeURIComponent(id)}`;
export const getDeviceProfiles = (signal?: AbortSignal) => api.get<RequestResponse<DeviceProfileInventory>>('/api/v1/device-profiles', { signal });
export const getDeviceProfile = (id: string, signal?: AbortSignal) => api.get<RequestResponse<DeviceProfile>>(deviceProfilePath(id), { signal });
export const createDeviceProfile = (type: DeviceProfileType, settings: DeviceProfileSettings) => api.post<RequestResponse<DeviceProfile>>('/api/v1/device-profiles', { type, settings });
export const updateDeviceProfile = (id: string, revision: string, settings: DeviceProfileSettings) => api.patch<RequestResponse<DeviceProfile>>(deviceProfilePath(id), { revision, settings });
export const getProfileRegistrations = (id: string, signal?: AbortSignal) => api.get<RequestResponse<DeviceProfileRegistration[]>>(`${deviceProfilePath(id)}/registrations`, { signal });
export const getProfileRouting = (id: string, signal?: AbortSignal) => api.get<RequestResponse<DeviceProfileRouting>>(`${deviceProfilePath(id)}/routing`, { signal });
export const updateProfileSplitTunnels = (id: string, change: DeviceProfileRoutingChange) => api.put<RequestResponse<DeviceProfileRouting>>(`${deviceProfilePath(id)}/split-tunnels`, change);
export const updateProfileFallback = (id: string, change: DeviceProfileFallbackChange) => api.put<RequestResponse<DeviceProfileRouting>>(`${deviceProfilePath(id)}/fallback-domains`, change);
export const getProfileDeletionPreview = (id: string, signal?: AbortSignal) => api.get<RequestResponse<DeviceProfileDeletePreview>>(`${deviceProfilePath(id)}/deletion-preview`, { signal });
export const deleteDeviceProfile = (id: string, confirmation: string) => api.delete<RequestResponse<{ id: string }>>(deviceProfilePath(id), { data: { confirmation, acknowledged: true } });
//#endregion

//#region Firewall API Requests
export const getFirewallPolicies = () => api.get<RequestResponse<FirewallPolicy[]>>('/api/v1/firewall/policies');
export const getFirewallPolicy = (id: string) => api.get<RequestResponse<FirewallPolicy>>(`/api/v1/firewall/policies/${encodeURIComponent(id)}`);
export const createFirewallPolicy = (data: CreateFirewallPolicyData) => api.post<RequestResponse<FirewallPolicy>>('/api/v1/firewall/policies', data);
export const updateFirewallPolicy = (id: string, data: ChangeFirewallPolicy) =>
  api.patch<RequestResponse<FirewallPolicy>>(`/api/v1/firewall/policies/${encodeURIComponent(id)}`, data);
export const cloneFirewallPolicy = (id: string, data: ChangeFirewallPolicy) =>
  api.post<RequestResponse<FirewallPolicy>>(`/api/v1/firewall/policies/${encodeURIComponent(id)}/clone`, data);
export const previewFirewallMove = (move: MoveFirewallPolicy) =>
  api.post<RequestResponse<FirewallPolicyOrderPreview>>('/api/v1/firewall/policies/reorder/preview', move);
export const moveFirewallPolicy = (move: MoveFirewallPolicy, confirmation: string) =>
  api.post<RequestResponse<FirewallPolicy[]>>('/api/v1/firewall/policies/reorder', { move, confirmation });
export const deleteFirewallPolicy = (id: string) => api.delete<RequestResponse<null>>(`/api/v1/firewall/policies/${id}`);
export const getFirewallCategories = () => api.get<RequestResponse<FirewallContentCategory[]>>('/api/v1/firewall/policies/categories');
export const getFirewallAppTypes = () => api.get<RequestResponse<any>>('/api/v1/firewall/policies/app_types');
export const getFirewallVirtualNetworks = (signal?: AbortSignal) =>
  api.get<RequestResponse<FirewallVirtualNetwork[]>>('/api/v1/firewall/policies/virtual_networks', { signal });
export const getGatewayUiOptions = () => api.get<RequestResponse<any>>('/api/v1/firewall/policies/ui_options');
export const getDlpFileTypes = () => api.get<RequestResponse<any>>('/api/v1/firewall/policies/dlp/file_types');
//#endregion

//#region Zero Trust Gateway Lists API requests
export const getGatewayLists = () => api.get<RequestResponse<ReusableList[]>>('/api/v1/lists');
export const createGatewayList = (data: CreateReusableList) => api.post<RequestResponse<ReusableList>>('/api/v1/lists', data);
export const getGatewayList = (id: string) => api.get<RequestResponse<ReusableList>>(`/api/v1/lists/${encodeURIComponent(id)}`);
export const previewGatewayListChange = (id: string, data: ReusableListChange, signal?: AbortSignal) =>
  api.post<RequestResponse<ReusableListChangePreview>>(`/api/v1/lists/${encodeURIComponent(id)}/change-preview`, data, { signal });
export const updateGatewayList = (id: string, data: ConfirmReusableListChange) =>
  api.patch<RequestResponse<ReusableList>>(`/api/v1/lists/${encodeURIComponent(id)}`, data);
export const updateGatewayListDetails = (id: string, data: Partial<ReusableListMetadata>) =>
  api.post<RequestResponse<ReusableList>>(`/api/v1/lists/${encodeURIComponent(id)}`, data);
//#endregion

//#region Policies API requests
export const getAccessPolicies = (page?: number, per_page?: number) => api.get<any>('/api/v1/policies', { params: { page, per_page } });
export const getAccessPolicy = (id: string) => api.get<RequestResponse<AccessPolicy>>(`/api/v1/policies/${encodeURIComponent(id)}`);
export const createAccessPolicy = (data: Partial<AccessPolicyDefinition>) => api.post<CloudflareResponse<AccessPolicy>>('/api/v1/cloudflare/access/policies', data);
export const getAccessServiceTokenOptions = () => api.get<RequestResponse<AccessSelectorOption[]>>('/api/v1/policies/service-token-options');
export const updateAccessPolicy = (id: string, changes: Partial<AccessPolicyDefinition>, expectedUpdatedAt?: string) =>
  api.put<RequestResponse<AccessPolicy>>(`/api/v1/policies/${encodeURIComponent(id)}`, { changes, expectedUpdatedAt });
export const getAppsUsingPolicy = (id:string) => api.get<RequestResponse<AccessApp[]>>(`/api/v1/policies/${id}/apps`);

function referencedResourcePath(kind: ReferencedResourceKind, id: string) {
  return `/api/v1/${kind === 'policy' ? 'policies' : 'lists'}/${encodeURIComponent(id)}`;
}

export const previewResourceDeletion = (kind: ReferencedResourceKind, id: string, signal?: AbortSignal) =>
  api.get<RequestResponse<ResourceDeletionPreview>>(`${referencedResourcePath(kind, id)}/deletion-preview`, { signal });
export const confirmResourceDeletion = (kind: ReferencedResourceKind, id: string, data: ConfirmResourceDeletion) =>
  api.delete<RequestResponse<null>>(referencedResourcePath(kind, id), { data });
//#endregion

//#region Access Apps API requests
export const getAccessApps = () => api.get<RequestResponse<CloudflareAccessApplication[]>>('/api/v1/cloudflare/access/apps');
export const getAccessApp=(id:string) => api.get<RequestResponse<CloudflareAccessApplication>>(`/api/v1/cloudflare/access/apps/${id}`);
export const createCfAccessApp = (data: any) => api.post<void>('/api/v1/cloudflare/access/apps', data);
//#endregion

//#region Cloudflare API requests
export const getDomains = () => api.get<RequestResponse<any[]>>('/api/v1/domains');
export const getCfAccessGroups = () => api.get<RequestResponse<AccessSelectorOption[]>>('/api/v1/cloudflare/access/groups');
export const getApplicationDns = (applicationId: string, signal?: AbortSignal) =>
  api.get<RequestResponse<ApplicationDnsLookup>>(`/api/v1/dns/application/${encodeURIComponent(applicationId)}`, { signal });
export const createDns = (data: CreateApplicationDns) => api.post<RequestResponse<ApplicationDnsChange>>('/api/v1/dns', data);
export const updateDns = (data: UpdateApplicationDns) => api.patch<RequestResponse<ApplicationDnsChange>>('/api/v1/dns', data);
export const deleteDns = (data: DeleteApplicationDns) => api.delete<RequestResponse<ApplicationDnsChange>>('/api/v1/dns', { data });
export const importCloudflareData = () => api.post<RequestResponse<{result: { users: number; applications: number }; logs: string[]}>>('/api/v1/cloudflare/import');
//#endregion

//#region R2 Storage API requests
export const getR2Buckets = () => api.get<RequestResponse<R2Bucket[]>>('/api/v1/r2');
export const getR2Bucket = (name: string) => api.get<RequestResponse<R2Bucket>>(`/api/v1/r2/${encodeURIComponent(name)}`);
export const createR2Bucket = (name: string) => api.post<RequestResponse<R2Bucket>>(`/api/v1/r2/${encodeURIComponent(name)}`);
export const deleteR2Bucket = (name: string) => api.delete<RequestResponse<void>>(`/api/v1/r2/${encodeURIComponent(name)}`);
export const getR2BucketDeletePreview = (name: string, signal?: AbortSignal) =>
  api.get<RequestResponse<R2BucketDeletePreview>>(`/api/v1/r2/${encodeURIComponent(name)}/delete-preview`, { signal });
export const getR2BucketDomain = (name: string, signal?: AbortSignal) =>
  api.get<RequestResponse<R2BucketURL>>(`/api/v1/r2/${encodeURIComponent(name)}/domain`, { signal });
export const getR2BucketObjects = (name: string) => api.get<RequestResponse<R2Object[]>>(`/api/v1/r2/${encodeURIComponent(name)}/objects`);
export const getR2TransferOptions = (signal?: AbortSignal) =>
  api.get<RequestResponse<R2TransferOptions>>('/api/v1/r2/transfers/options', { signal });
export const createR2Folder = (bucket: string, key: string, signal?: AbortSignal) =>
  api.post<RequestResponse<R2Object>>(`/api/v1/r2/${encodeURIComponent(bucket)}/folders`, { key }, { signal });
const r2ObjectPath = (bucket: string, key: string) => `/api/v1/r2/${encodeURIComponent(bucket)}/objects/${encodeURIComponent(key)}`;
const r2MultipartPath = (bucket: string, id: string) => `/api/v1/r2/${encodeURIComponent(bucket)}/multipart/${encodeURIComponent(id)}`;

export const createR2Object = (bucket: string, key: string, file: File, signal: AbortSignal, onBytes: (loaded: number) => void) =>
  api.post<RequestResponse<R2Object>>(r2ObjectPath(bucket, key), file, {
    headers: { 'Content-Type': R2_BINARY_CONTENT_TYPE, [R2_OBJECT_CONTENT_TYPE_HEADER]: file.type || R2_BINARY_CONTENT_TYPE },
    signal, onUploadProgress: ({ loaded }) => onBytes(loaded),
  });
export const startR2Multipart = (bucket: string, key: string, file: File) =>
  api.post<RequestResponse<R2MultipartStart>>(r2ObjectPath(bucket, key) + '/multipart', { size: file.size, contentType: file.type }, { timeout: 135_000 });
export const uploadR2Part = (bucket: string, id: string, part: number, bytes: Blob, signal: AbortSignal, onBytes: (loaded: number) => void) =>
  api.put<RequestResponse<void>>(r2MultipartPath(bucket, id) + '/parts/' + part, bytes, {
    headers: { 'Content-Type': R2_BINARY_CONTENT_TYPE }, signal, onUploadProgress: ({ loaded }) => onBytes(loaded),
  });
export const completeR2Multipart = (bucket: string, id: string, signal: AbortSignal) =>
  api.post<RequestResponse<R2Object>>(r2MultipartPath(bucket, id) + '/complete', undefined, { signal });
export const cancelR2Multipart = (bucket: string, id: string) =>
  api.delete<RequestResponse<void>>(r2MultipartPath(bucket, id), { timeout: 20_000 });

export const issueR2Download = (bucket: string, key: string) =>
  api.post<RequestResponse<R2DownloadGrant>>(r2ObjectPath(bucket, key) + '/download');
export const r2DownloadPath = (id: string) => `/api/v1/r2/downloads/${encodeURIComponent(id)}`;
export const previewR2Object = (bucket: string, key: string, signal: AbortSignal) =>
  r2ObjectBlob(r2ObjectPath(bucket, key) + '/preview', signal);

async function r2ObjectBlob(path: string, signal?: AbortSignal) {
  try {
    return await api.get<Blob>(path, { responseType: 'blob', signal });
  } catch (error) {
    const response = isAxiosError<Blob>(error) ? error.response?.data : undefined;
    if (response instanceof Blob && response.type.includes('application/json')) {
      const data: RequestResponse<never> | undefined = await response.text().then(
        text => { try { return JSON.parse(text); } catch { return undefined; } },
      );
      if (typeof data?.message === 'string') throw new Error(data.message);
    }
    throw error;
  }
}
export const deleteR2Object = (bucket: string, key: string) => api.delete<RequestResponse<void>>(`/api/v1/r2/${encodeURIComponent(bucket)}/objects/${encodeURIComponent(key)}`);
//#endregion
