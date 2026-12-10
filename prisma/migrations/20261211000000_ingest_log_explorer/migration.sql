-- Keep existing traffic rows in place. The packaged SQLite 3.53+ supports relaxing constraints without a table copy.
ALTER TABLE "CloudflareDNSLog" ALTER COLUMN "query" DROP NOT NULL;
ALTER TABLE "CloudflareDNSLog" ALTER COLUMN "query_type" DROP NOT NULL;
ALTER TABLE "CloudflareDNSLog" ALTER COLUMN "policy_uuid" DROP NOT NULL;
ALTER TABLE "CloudflareDNSLog" ALTER COLUMN "location_uuid" DROP NOT NULL;
ALTER TABLE "CloudflareDNSLog" ALTER COLUMN "source_ip" DROP NOT NULL;
ALTER TABLE "CloudflareDNSLog" ALTER COLUMN "destination_ip" DROP NOT NULL;
ALTER TABLE "CloudflareDNSLog" ALTER COLUMN "destination_port" DROP NOT NULL;
ALTER TABLE "CloudflareDNSLog" ALTER COLUMN "protocol" DROP NOT NULL;
ALTER TABLE "CloudflareDNSLog" ALTER COLUMN "decision" DROP NOT NULL;
ALTER TABLE "CloudflareDNSLog" ALTER COLUMN "blocked" DROP NOT NULL;
ALTER TABLE "CloudflareDNSLog" ALTER COLUMN "overridden" DROP NOT NULL;
ALTER TABLE "CloudflareDNSLog" ALTER COLUMN "query_category_ids" DROP NOT NULL;
ALTER TABLE "CloudflareDNSLog" ALTER COLUMN "initial_category_ids" DROP NOT NULL;
ALTER TABLE "CloudflareDNSLog" ALTER COLUMN "rdata" DROP NOT NULL;
ALTER TABLE "CloudflareDNSLog" ALTER COLUMN "email" DROP NOT NULL;
ALTER TABLE "CloudflareDNSLog" ALTER COLUMN "user_id" DROP NOT NULL;
ALTER TABLE "CloudflareDNSLog" ALTER COLUMN "device_id" DROP NOT NULL;
ALTER TABLE "CloudflareDNSLog" ALTER COLUMN "dnssec_validation_disabled" DROP NOT NULL;
ALTER TABLE "CloudflareDNSLog" ALTER COLUMN "ede_errors" DROP NOT NULL;
ALTER TABLE "CloudflareDNSLog" ALTER COLUMN "src_country" DROP NOT NULL;
ALTER TABLE "CloudflareDNSLog" ALTER COLUMN "tenant_configuration_account_id" DROP NOT NULL;
ALTER TABLE "CloudflareDNSLog" ALTER COLUMN "rcode" DROP NOT NULL;
ALTER TABLE "CloudflareDNSLog" ALTER COLUMN "time_zone_inferred_method" DROP NOT NULL;
ALTER TABLE "CloudflareDNSLog" ALTER COLUMN "custom_resolver_address" DROP NOT NULL;
ALTER TABLE "CloudflareDNSLog" ALTER COLUMN "custom_resolver_response" DROP NOT NULL;
ALTER TABLE "CloudflareDNSLog" ALTER COLUMN "custom_resolver_time_in_ms" DROP NOT NULL;
ALTER TABLE "CloudflareDNSLog" ALTER COLUMN "custom_resolver_rule_uuid" DROP NOT NULL;
ALTER TABLE "CloudflareDNSLog" ALTER COLUMN "is_response_cached" DROP NOT NULL;
ALTER TABLE "CloudflareDNSLog" ALTER COLUMN "colo_id" DROP NOT NULL;
ALTER TABLE "CloudflareDNSLog" ALTER COLUMN "metal_id" DROP NOT NULL;
ALTER TABLE "CloudflareDNSLog" ALTER COLUMN "resolved_ips" DROP NOT NULL;
ALTER TABLE "CloudflareDNSLog" ALTER COLUMN "authoritative_nameserver_ips" DROP NOT NULL;
ALTER TABLE "CloudflareDNSLog" ALTER COLUMN "doh_subdomain" DROP NOT NULL;
ALTER TABLE "CloudflareDNSLog" ALTER COLUMN "resolved_country_codes" DROP NOT NULL;
ALTER TABLE "CloudflareDNSLog" ALTER COLUMN "resolved_continent_codes" DROP NOT NULL;
ALTER TABLE "CloudflareDNSLog" ALTER COLUMN "src_country_code" DROP NOT NULL;
ALTER TABLE "CloudflareDNSLog" ALTER COLUMN "src_continent_code" DROP NOT NULL;
ALTER TABLE "CloudflareDNSLog" ALTER COLUMN "cnames" DROP NOT NULL;
DROP INDEX "CloudflareDNSLog_query_id_key";
ALTER TABLE "CloudflareDNSLog" ALTER COLUMN "query_id" DROP NOT NULL;
ALTER TABLE "CloudflareDNSLog" ALTER COLUMN "internal_dns_rcode" DROP NOT NULL;
ALTER TABLE "CloudflareDNSLog" ALTER COLUMN "internal_dns_time_in_ms" DROP NOT NULL;
ALTER TABLE "CloudflareDNSLog" ALTER COLUMN "redirect_target_uri" DROP NOT NULL;
ALTER TABLE "CloudflareDNSLog" ALTER COLUMN "registration_id" DROP NOT NULL;
ALTER TABLE "CloudflareDNSLog" ALTER COLUMN "matched_tunnel_type" DROP NOT NULL;
ALTER TABLE "CloudflareDNSLog" ALTER COLUMN "response_time_ms" DROP NOT NULL;
ALTER TABLE "CloudflareDNSLog" ADD COLUMN "logSource" TEXT;
ALTER TABLE "CloudflareDNSLog" ADD COLUMN "sourceDatetime" TEXT;
ALTER TABLE "CloudflareDNSLog" ADD COLUMN "importedAt" DATETIME;
ALTER TABLE "CloudflareDNSLog" ADD COLUMN "loggedPolicyName" TEXT;
ALTER TABLE "CloudflareDNSLog" ADD COLUMN "loggedDeviceName" TEXT;
ALTER TABLE "CloudflareDNSLog" ADD COLUMN "queryTypeCode" INTEGER;
ALTER TABLE "CloudflareDNSLog" ADD COLUMN "matchedCategoryIds" JSONB;

DROP INDEX "CloudflareNetworkLog_session_id_key";
ALTER TABLE "CloudflareNetworkLog" ALTER COLUMN "session_id" DROP NOT NULL;
ALTER TABLE "CloudflareNetworkLog" ALTER COLUMN "account_id" DROP NOT NULL;
ALTER TABLE "CloudflareNetworkLog" ALTER COLUMN "user_id" DROP NOT NULL;
ALTER TABLE "CloudflareNetworkLog" ALTER COLUMN "device_id" DROP NOT NULL;
ALTER TABLE "CloudflareNetworkLog" ALTER COLUMN "virtual_network_id" DROP NOT NULL;
ALTER TABLE "CloudflareNetworkLog" ALTER COLUMN "rule_id" DROP NOT NULL;
ALTER TABLE "CloudflareNetworkLog" ALTER COLUMN "action" DROP NOT NULL;
ALTER TABLE "CloudflareNetworkLog" ALTER COLUMN "action_name" DROP NOT NULL;
ALTER TABLE "CloudflareNetworkLog" ALTER COLUMN "source_ip" DROP NOT NULL;
ALTER TABLE "CloudflareNetworkLog" ALTER COLUMN "source_internal_ip" DROP NOT NULL;
ALTER TABLE "CloudflareNetworkLog" ALTER COLUMN "source_port" DROP NOT NULL;
ALTER TABLE "CloudflareNetworkLog" ALTER COLUMN "destination_ip" DROP NOT NULL;
ALTER TABLE "CloudflareNetworkLog" ALTER COLUMN "destination_port" DROP NOT NULL;
ALTER TABLE "CloudflareNetworkLog" ALTER COLUMN "override_ip" DROP NOT NULL;
ALTER TABLE "CloudflareNetworkLog" ALTER COLUMN "override_port" DROP NOT NULL;
ALTER TABLE "CloudflareNetworkLog" ALTER COLUMN "transport" DROP NOT NULL;
ALTER TABLE "CloudflareNetworkLog" ALTER COLUMN "email" DROP NOT NULL;
ALTER TABLE "CloudflareNetworkLog" ALTER COLUMN "sni" DROP NOT NULL;
ALTER TABLE "CloudflareNetworkLog" ALTER COLUMN "last_authenticated_at" DROP NOT NULL;
ALTER TABLE "CloudflareNetworkLog" ALTER COLUMN "src_country" DROP NOT NULL;
ALTER TABLE "CloudflareNetworkLog" ALTER COLUMN "dst_country" DROP NOT NULL;
ALTER TABLE "CloudflareNetworkLog" ALTER COLUMN "src_continent" DROP NOT NULL;
ALTER TABLE "CloudflareNetworkLog" ALTER COLUMN "dst_continent" DROP NOT NULL;
ALTER TABLE "CloudflareNetworkLog" ALTER COLUMN "proxy_endpoint" DROP NOT NULL;
ALTER TABLE "CloudflareNetworkLog" ALTER COLUMN "detected_protocol" DROP NOT NULL;
ALTER TABLE "CloudflareNetworkLog" ALTER COLUMN "access_app_auds" DROP NOT NULL;
ALTER TABLE "CloudflareNetworkLog" ALTER COLUMN "colo_id" DROP NOT NULL;
ALTER TABLE "CloudflareNetworkLog" ALTER COLUMN "metal_id" DROP NOT NULL;
ALTER TABLE "CloudflareNetworkLog" ALTER COLUMN "application_ids" DROP NOT NULL;
ALTER TABLE "CloudflareNetworkLog" ALTER COLUMN "category_ids" DROP NOT NULL;
ALTER TABLE "CloudflareNetworkLog" ALTER COLUMN "redirect_target_uri" DROP NOT NULL;
ALTER TABLE "CloudflareNetworkLog" ALTER COLUMN "registration_id" DROP NOT NULL;
ALTER TABLE "CloudflareNetworkLog" ADD COLUMN "logSource" TEXT;
ALTER TABLE "CloudflareNetworkLog" ADD COLUMN "sourceDatetime" TEXT;
ALTER TABLE "CloudflareNetworkLog" ADD COLUMN "importedAt" DATETIME;
ALTER TABLE "CloudflareNetworkLog" ADD COLUMN "loggedPolicyName" TEXT;
ALTER TABLE "CloudflareNetworkLog" ADD COLUMN "loggedDeviceName" TEXT;
ALTER TABLE "CloudflareNetworkLog" ADD COLUMN "onramp" TEXT;
ALTER TABLE "CloudflareNetworkLog" ADD COLUMN "offramp" TEXT;

ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "session_id" DROP NOT NULL;
DROP INDEX "CloudflareHTTPLog_request_id_key";
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "request_id" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "account_id" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "user_id" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "email" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "device_id" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "rule_id" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "action" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "action_name" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "is_isolated" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "http_host" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "http_method" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "http_method_name" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "http_version" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "http_version_name" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "http_status_code" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "url" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "referer" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "user_agent" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "source_ip" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "source_internal_ip" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "source_port" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "destination_ip" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "destination_port" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "uploaded_file_names" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "downloaded_file_names" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "upload_matched_dlp_profiles" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "download_matched_dlp_profiles" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "upload_matched_dlp_profileEntries" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "download_matched_dlp_profileEntries" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "dlp_match_context" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "file_info" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "blocked_file_name" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "blocked_file_type" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "blocked_file_hash" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "blocked_file_size" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "blocked_file_reason" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "added_headers" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "last_authenticated_at" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "request_antivirus_scanned" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "response_antivirus_scanned" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "quarantined" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "src_country" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "dst_country" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "src_continent" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "dst_continent" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "proxy_endpoint" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "untrusted_cert_action" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "access_app_aud" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "colo_id" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "metal_id" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "application_ids" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "application_type_ids" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "category_ids" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "virtual_network_id" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "forensic_copy_status" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "redirect_target_uri" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "registration_id" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "gen_ai_prompt_request" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "gen_ai_prompt_response" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "gen_ai_conversation" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "application_statuses" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "app_control_info" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "upload_matched_dlp_data_classes" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "download_matched_dlp_data_classes" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "upload_matched_dlp_data_tags" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "download_matched_dlp_data_tags" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "upload_matched_dlp_sensitivity_levels" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ALTER COLUMN "download_matched_dlp_sensitivity_levels" DROP NOT NULL;
ALTER TABLE "CloudflareHTTPLog" ADD COLUMN "logSource" TEXT;
ALTER TABLE "CloudflareHTTPLog" ADD COLUMN "sourceDatetime" TEXT;
ALTER TABLE "CloudflareHTTPLog" ADD COLUMN "importedAt" DATETIME;
ALTER TABLE "CloudflareHTTPLog" ADD COLUMN "loggedPolicyName" TEXT;
ALTER TABLE "CloudflareHTTPLog" ADD COLUMN "loggedDeviceName" TEXT;
ALTER TABLE "CloudflareHTTPLog" ADD COLUMN "offramp" TEXT;

CREATE TABLE "CloudflareNetworkSession" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "sourceAccountId" TEXT NOT NULL,
  "eventTimeMs" BIGINT NOT NULL,
  "sourceDatetime" TEXT NOT NULL,
  "importedAt" DATETIME NOT NULL,
  "sessionId" TEXT,
  "sessionStart" TEXT,
  "sessionEnd" TEXT,
  "sessionEndMs" BIGINT,
  "userId" TEXT,
  "email" TEXT,
  "deviceId" TEXT,
  "deviceName" TEXT,
  "bytesSent" BIGINT,
  "bytesReceived" BIGINT,
  "originIp" TEXT,
  "originPort" INTEGER,
  "resolvedFqdn" TEXT,
  "sni" TEXT,
  "protocol" TEXT,
  "detectedProtocol" TEXT,
  "onrampType" TEXT,
  "offramp" TEXT,
  "destinationTunnelId" TEXT,
  "destinationReplicaId" TEXT,
  "egressRuleId" TEXT,
  "egressRuleName" TEXT,
  "connectionCloseReason" TEXT,
  "clientTcpHandshakeMs" INTEGER,
  "clientTlsHandshakeMs" INTEGER,
  "originTlsHandshakeMs" INTEGER,
  "originTlsCertificateValidation" TEXT,
  "ruleEvaluationMs" INTEGER,
  "durationMs" BIGINT
);
CREATE INDEX "CloudflareNetworkSession_sourceAccountId_sessionEndMs_id_idx" ON "CloudflareNetworkSession"("sourceAccountId", "sessionEndMs", "id");
CREATE INDEX "CloudflareNetworkSession_sourceAccountId_sessionId_idx" ON "CloudflareNetworkSession"("sourceAccountId", "sessionId");
CREATE INDEX "CloudflareNetworkSession_eventTimeMs_id_idx" ON "CloudflareNetworkSession"("eventTimeMs", "id");

CREATE TABLE "GatewayLogExplorerState" (
  "accountId" TEXT PRIMARY KEY NOT NULL,
  "cutoverMs" BIGINT NOT NULL,
  "firstSlotMs" BIGINT NOT NULL,
  "leaseToken" TEXT,
  "leaseUntilMs" BIGINT
);

CREATE TABLE "GatewayLogExplorerWindow" (
  "accountId" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "endMs" BIGINT NOT NULL,
  "startMs" BIGINT NOT NULL,
  "availableFromMs" BIGINT NOT NULL,
  "cursorAt" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "runId" TEXT NOT NULL,
  "attempts" INTEGER NOT NULL DEFAULT 1,
  "slices" INTEGER NOT NULL DEFAULT 0,
  "fetched" INTEGER NOT NULL DEFAULT 0,
  "inserted" INTEGER NOT NULL DEFAULT 0,
  "duplicates" INTEGER NOT NULL DEFAULT 0,
  "ignored" INTEGER NOT NULL DEFAULT 0,
  "startedAt" DATETIME NOT NULL,
  "finishedAt" DATETIME,
  "lastError" TEXT,
  PRIMARY KEY ("accountId", "category", "kind", "endMs")
);
CREATE INDEX "GatewayLogExplorerWindow_endMs_idx" ON "GatewayLogExplorerWindow"("endMs");
CREATE INDEX "GatewayLogExplorerWindow_runId_idx" ON "GatewayLogExplorerWindow"("runId");

CREATE INDEX "CloudflareNetworkLog_sourceAccountId_session_id_idx" ON "CloudflareNetworkLog"("sourceAccountId", "session_id") WHERE logSource = 'log_explorer' AND session_id IS NOT NULL;
CREATE INDEX "CloudflareHTTPLog_sourceAccountId_session_id_idx" ON "CloudflareHTTPLog"("sourceAccountId", "session_id") WHERE logSource = 'log_explorer' AND session_id IS NOT NULL;
