import { Injectable } from '@nestjs/common';
import { CloudflareService } from '../cloudflare/cloudflare.service';
import { CloudflareDNSRecord, CloudflareResponse, CloudflareIngressRule, CloudflareTunnelConfig } from '../cloudflare/cloudflare.types';
import { PrismaService } from 'src/prisma.service';
import { NotificationsService } from 'src/notifications/notifications.service';
import { ApplicationExposureTypeEnum } from 'src/shared/types';
import { formatUrl } from '../common/utility';

@Injectable()
export class ImportService {
  constructor(
    private readonly cloudflareService: CloudflareService,
    private readonly prisma: PrismaService,
    private readonly logger: Console,
    private readonly notificationsService: NotificationsService
  ) {}

  async importLogs(from: string, to: string, jobName?: string) {
    const _from = new Date(from);
    const _to = new Date(to);
    const query = `from=${_from}&to=${_to}`;
    const history = await this.prisma.logImportHistory.create({
      data: {
        job_name: jobName || `Log Import from ${from} to ${to}`,
        started_at: new Date(),
        status: 'STARTED',
        message: 'Job started'
      }
    });

    try {
      const logs = await this.cloudflareService.getTrafficLogs(query, query, query);
      if (logs?.result) {
        await this.storeDNSLogs(logs.result.dns);
        await this.storeNetworkLogs(logs.result.l4);
        await this.storeHTTPLogs(logs.result.http);
        await this.prisma.logImportHistory.update({
          where: { id: history.id },
          data: {
            completed_at: new Date(),
            status: 'SUCCESS',
            message: 'Import successful'
          }
        });
      }
    } catch (e: unknown) {
      await this.prisma.logImportHistory.update({
        where: { id: history.id },
        data: {
          completed_at: new Date(),
          status: 'FAILED',
          message: `Import failed: ${(e as Error).message}`
        }
      });
      this.logger.error('Error occurred while importing logs:', e);
    }
  }

  async importData() {
    const db = this.prisma;
    const results = {
      users: 0,
      applications: 0
    };
    try {
      results.users = await this.cloudflareService.importAccountMembers();

      //Read DNS Records
      const zones = await this.cloudflareService.getZones();
      const dnsRecords: CloudflareDNSRecord[] = [];
      const zoneDnsRecordRequests: Promise<CloudflareResponse<CloudflareDNSRecord[]>>[] = [];
      if (zones.result) {
        for (const zone of zones.result) zoneDnsRecordRequests.push(this.cloudflareService.getDnsRecords(zone.id));
        const zoneDnsRes = await Promise.all(zoneDnsRecordRequests);
        for (const dnsRes of zoneDnsRes) dnsRecords.splice(dnsRecords.length, 0, ...dnsRes.result);
      }

      //Read Tunnel Configurations
      const tunnels = await this.cloudflareService.getTunnels();
      const tunnelConfigurations: CloudflareIngressRule[] = [];
      const tunnelConfigRequests: Promise<CloudflareResponse<CloudflareTunnelConfig>>[] = [];
      if (tunnels.result) {
        for (const tunnel of tunnels.result) tunnelConfigRequests.push(this.cloudflareService.getTunnelConfig(tunnel.id));
        const tunnelConfigRes = await Promise.all(tunnelConfigRequests);
        for (const tunnelConfig of tunnelConfigRes) tunnelConfigurations.splice(tunnelConfigurations.length, 0, ...(tunnelConfig.result?.config?.ingress || []));
      }

      // 2. Import Applications (Access Applications)
      this.logger.log('Fetching access applications...');
      const appsRes = await this.cloudflareService.getAccessApps();
      if (appsRes?.result) {
        const fetchedAppIds = new Set<string>();
        this.logger.log(`Found ${appsRes.result.length} apps. Upserting to database...`);
        for (const cfApp of appsRes.result) {
          fetchedAppIds.add(cfApp.id || '');
          let publicUrl = '';
          let publicUrls: string[] = [];
          let destinationType = '';
          let destinationUrl = '';
          let exposureType = '';
          let dnsRecordIds: string[] = [];
          let dnsRecordId = '';
          let tunnelIds: string[] = [];
          let tunnelId = '';
          if (cfApp?.destinations?.[0]?.type === 'public' || cfApp.type === 'bookmark' || cfApp.type === 'warp') {
            publicUrls = (cfApp?.destinations?.map((url) => (url.type === 'public' ? formatUrl(url.uri) : formatUrl(cfApp.domain))) || [formatUrl(cfApp.domain)]).filter((url): url is string => url !== null && url !== undefined && url !== '');

            publicUrl = JSON.stringify(publicUrls.filter((url) => !!url));
            exposureType = cfApp?.policies && Array.isArray(cfApp.policies) && cfApp.policies.length > 0 ? ApplicationExposureTypeEnum.PUBLIC_WITH_ACCESS : ApplicationExposureTypeEnum.PUBLIC;

            //Set DNS Record
            dnsRecordIds = publicUrls.map((url) => dnsRecords.find((dns) => dns.name.toLowerCase() === new URL(url).host.toLowerCase())?.id || '');
            dnsRecordId = JSON.stringify(dnsRecordIds.filter((id) => !!id));

            //Set TunnelId
            //tunnelId = dnsRecords.find((dns) => dns.name.toLowerCase() === publicUrl.toLowerCase())?.content?.split('.cfargotunnel.com')[0] || '';
            tunnelIds = publicUrls.map((url) => dnsRecords.find((dns) => dns.name.toLowerCase() === new URL(url).host.toLowerCase())?.content?.split('.cfargotunnel.com')[0] || '');
            tunnelId = JSON.stringify(tunnelIds.filter((id) => !!id));

            // Set Destination URL using the first tunnel configuration that matches any public URL hostname
            const matchingTunnelConfig = tunnelConfigurations.find((config) => publicUrls.some((url) => config.hostname?.toLowerCase() === new URL(url).host.toLowerCase()));
            destinationUrl = matchingTunnelConfig?.service || '';

            destinationType = 'URI';
          } else if (cfApp?.destinations?.[0]?.type === 'private') {
            destinationUrl = `${cfApp.destinations[0].cidr?.split('/')[0]}:${cfApp.destinations[0].port_range || ''}`;
            destinationType = 'CIDR';
            exposureType = ApplicationExposureTypeEnum.WARP;
          }

          await db.application.upsert({
            where: { id: cfApp.id },
            update: {
              name: cfApp.name,
              publicUrl,
              destinationType,
              destinationUrl,
              exposureType,
              tunnelId,
              dnsRecordId,
              logoUrl: cfApp.logo_url
            },
            create: {
              id: cfApp.id,
              name: cfApp.name || '',
              publicUrl,
              destinationType,
              destinationUrl,
              exposureType,
              tunnelId,
              dnsRecordId,
              logoUrl: cfApp.logo_url
            }
          });
          results.applications++;
        }

        const localApps = await db.application.findMany({
          select: { id: true }
        });

        const orphansToDelete = localApps.filter((a) => !fetchedAppIds.has(a.id)).map((a) => a.id);

        if (orphansToDelete.length > 0) {
          this.logger.log(`Cleaning up ${orphansToDelete.length} orphan applications...`);
          await db.application.deleteMany({
            where: { id: { in: orphansToDelete } }
          });
        }
      }

      this.logger.log('Import completed successfully:', results);
      return results;
    } catch (e: unknown) {
      const err = e as Error;
      this.logger.error('Import failed with error:', err.message);
      throw e;
    }
  }

  private async storeDNSLogs(logs) {
    if (!logs.length) {
      return;
    }
    const data = logs.map((log) => ({
      query: log.query,
      query_type: log.query_type,
      policy_uuid: log.policy_uuid,
      location_uuid: log.location_uuid,
      source_ip: log.source_ip,
      destination_ip: log.destination_ip,
      destination_port: log.destination_port,
      protocol: log.protocol,
      datetime: new Date(log.datetime * 1000),
      decision: log.decision,
      blocked: log.blocked,
      overridden: log.overridden,
      query_category_ids: JSON.stringify(log.query_category_ids || []),
      initial_category_ids: JSON.stringify(log.initial_category_ids || []),
      cname_category_ids: JSON.stringify(log.cname_category_ids || []),
      rdata: JSON.stringify(log.rdata || []),
      email: log.email,
      user_id: log.user_id,
      device_id: log.device_id,
      dnssec_validation_disabled: log.dnssec_validation_disabled,
      ede_errors: JSON.stringify(log.ede_errors || []),
      src_country: log.src_country,
      tenant_configuration_account_id: log.tenant_configuration_account_id,
      host_application_id: log.host_application_id,
      rcode: log.rcode,
      time_zone_inferred_method: log.time_zone_inferred_method,
      custom_resolver_address: log.custom_resolver_address,
      custom_resolver_response: log.custom_resolver_response,
      custom_resolver_time_in_ms: log.custom_resolver_time_in_ms,
      custom_resolver_rule_uuid: log.custom_resolver_rule_uuid,
      is_response_cached: log.is_response_cached,
      colo_id: log.colo_id,
      metal_id: log.metal_id,
      resolved_ips: JSON.stringify(log.resolved_ips || []),
      authoritative_nameserver_ips: JSON.stringify(log.authoritative_nameserver_ips || []),
      doh_subdomain: log.doh_subdomain,
      dot_subdomain: log.dot_subdomain,
      resolved_country_codes: JSON.stringify(log.resolved_country_codes || []),
      resolved_continent_codes: JSON.stringify(log.resolved_continent_codes || []),
      src_country_code: log.src_country_code,
      src_continent_code: log.src_continent_code,
      cnames: JSON.stringify(log.cnames || []),
      query_id: log.query_id,
      resolver_rule_id: log.resolver_rule_id,
      internal_dns_rcode: log.internal_dns_rcode,
      internal_dns_time_in_ms: log.internal_dns_time_in_ms,
      redirect_target_uri: log.redirect_target_uri,
      registration_id: log.registration_id,
      query_application_ids: JSON.stringify(log.query_application_ids || []),
      matched_tunnel_type: log.matched_tunnel_type,
      response_time_ms: log.response_time_ms
    }));
    await this.prisma.cloudflareDNSLog.createMany({ data });
  }
  private async storeNetworkLogs(logs) {
    if (!logs.length) {
      return;
    }
    const data = logs.map((log) => ({
      session_id: log.session_id,
      datetime: new Date(log.datetime * 1000),
      account_id: log.account_id,
      user_id: log.user_id,
      device_id: log.device_id,
      virtual_network_id: log.virtual_network_id,
      rule_id: log.rule_id,
      action: log.action,
      action_name: log.action_name,
      source_ip: log.source_ip,
      source_internal_ip: log.source_internal_ip,
      source_port: log.source_port,
      destination_ip: log.destination_ip,
      destination_port: log.destination_port,
      override_ip: log.override_ip,
      override_port: log.override_port,
      transport: log.transport,
      email: log.email,
      sni: log.sni,
      last_authenticated_at: new Date(log.last_authenticated_at * 1000),
      src_country: log.src_country,
      dst_country: log.dst_country,
      src_continent: log.src_continent,
      dst_continent: log.dst_continent,
      proxy_endpoint: log.proxy_endpoint,
      detected_protocol: log.detected_protocol,
      access_app_auds: JSON.stringify(log.access_app_auds || []),
      colo_id: log.colo_id,
      metal_id: log.metal_id,
      application_ids: JSON.stringify(log.application_ids || []),
      category_ids: JSON.stringify(log.category_ids || []),
      redirect_target_uri: log.redirect_target_uri,
      registration_id: log.registration_id
    }));
    await this.prisma.cloudflareNetworkLog.createMany({ data });
  }
  private async storeHTTPLogs(logs) {
    if (!logs.length) {
      return;
    }
    const data = logs.map((log) => ({
      session_id: log.session_id,
      datetime: new Date(log.datetime * 1000),
      request_id: log.request_id,
      account_id: log.account_id,
      user_id: log.user_id,
      email: log.email,
      device_id: log.device_id,
      rule_id: log.rule_id,
      action: log.action,
      action_name: log.action_name,
      is_isolated: log.is_isolated,
      http_host: log.http_host,
      http_method: log.http_method,
      http_method_name: log.http_method_name,
      http_version: log.http_version,
      http_version_name: log.http_version_name,
      http_status_code: log.http_status_code,
      url: log.url,
      referer: log.referer,
      user_agent: log.user_agent,
      source_ip: log.source_ip,
      source_internal_ip: log.source_internal_ip,
      source_port: log.source_port,
      destination_ip: log.destination_ip,
      destination_port: log.destination_port,
      uploaded_file_names: JSON.stringify(log.uploaded_file_names || []),
      downloaded_file_names: JSON.stringify(log.downloaded_file_names || []),
      upload_matched_dlp_profiles: JSON.stringify(log.upload_matched_dlp_profiles || []),
      download_matched_dlp_profiles: JSON.stringify(log.download_matched_dlp_profiles || []),
      upload_matched_dlp_profileEntries: JSON.stringify(log.upload_matched_dlp_profileEntries || []),
      download_matched_dlp_profileEntries: JSON.stringify(log.download_matched_dlp_profileEntries || []),
      dlp_match_context: log.dlp_match_context,
      dlp_match_context_parsed: log.dlp_match_context_parsed,
      file_info: JSON.stringify(log.file_info || { f: [] }),
      blocked_file_name: log.blocked_file_name,
      blocked_file_type: log.blocked_file_type,
      blocked_file_hash: log.blocked_file_hash,
      blocked_file_size: log.blocked_file_size,
      blocked_file_reason: log.blocked_file_reason,
      added_headers: JSON.stringify(log.added_headers || []),
      last_authenticated_at: new Date(log.last_authenticated_at * 1000),
      request_antivirus_scanned: log.request_antivirus_scanned,
      response_antivirus_scanned: log.response_antivirus_scanned,
      quarantined: log.quarantined,
      src_country: log.src_country,
      dst_country: log.dst_country,
      src_continent: log.src_continent,
      dst_continent: log.dst_continent,
      proxy_endpoint: log.proxy_endpoint,
      untrusted_cert_action: log.untrusted_cert_action,
      access_app_aud: log.access_app_aud,
      colo_id: log.colo_id,
      metal_id: log.metal_id,
      application_ids: JSON.stringify(log.application_ids || []),
      application_type_ids: JSON.stringify(log.application_type_ids || []),
      category_ids: JSON.stringify(log.category_ids || []),
      virtual_network_id: log.virtual_network_id,
      forensic_copy_status: log.forensic_copy_status,
      redirect_target_uri: log.redirect_target_uri,
      registration_id: log.registration_id,
      gen_ai_prompt_request: log.gen_ai_prompt_request,
      gen_ai_prompt_response: log.gen_ai_prompt_response,
      gen_ai_conversation: log.gen_ai_conversation,
      application_statuses: JSON.stringify(log.application_statuses || []),
      app_control_info: JSON.stringify(log.app_control_info || null),
      upload_matched_dlp_data_classes: JSON.stringify(log.upload_matched_dlp_data_classes || []),
      download_matched_dlp_data_classes: JSON.stringify(log.download_matched_dlp_data_classes || []),
      upload_matched_dlp_data_tags: JSON.stringify(log.upload_matched_dlp_data_tags || []),
      download_matched_dlp_data_tags: JSON.stringify(log.download_matched_dlp_data_tags || []),
      upload_matched_dlp_sensitivity_levels: JSON.stringify(log.upload_matched_dlp_sensitivity_levels || []),
      download_matched_dlp_sensitivity_levels: JSON.stringify(log.download_matched_dlp_sensitivity_levels || [])
    }));
    await this.prisma.cloudflareHTTPLog.createMany({ data });
  }
}
