// https://developers.cloudflare.com/cloudflare-one/traffic-controls/domain-categories/
// Documented Gateway taxonomy snapshot, December 2026. These are provider category IDs.
const threatIds = new Set(['21', '68', '80', '187', '83', '117', '131', '188', '134', '151', '153', '175', '176', '178', '191']);
export function threatCategoryEvidence(categories: string[], known: boolean) {
    return categories.some(id => threatIds.has(id)) ? 'recorded-threat' : known ? 'no-listed-threat' : 'unknown';
}
// https://developers.cloudflare.com/logs/logpush/logpush-job/datasets/account/zero_trust_network_sessions/
const errors = new Set(['CLIENT_TLS_ERROR', 'CLIENT_ERROR', 'ORIGIN_TLS_ERROR', 'ORIGIN_ERROR', 'ORIGIN_UNREACHABLE',
    'ORIGIN_UNROUTABLE', 'PROXY_CONN_REFUSED', 'EGRESS_PORT_ALLOCATION_ERROR', 'MISMATCHED_IP_VERSIONS',
    'TOO_MANY_ACTIVE_SESSIONS_FOR_ACCOUNT', 'TOO_MANY_ACTIVE_SESSIONS_FOR_USER', 'TOO_MANY_NEW_SESSIONS_FOR_ACCOUNT', 'TOO_MANY_NEW_SESSIONS_FOR_USER']);
export function tcpCloseOutcome(protocol: string | null | undefined, reason: string | null | undefined) {
    if (protocol?.trim().toUpperCase() !== 'TCP')
        return 'not-eligible';
    const value = reason?.trim().toUpperCase();
    if (value && errors.has(value))
        return 'error';
    if (value === 'CLIENT_IDLE_TIMEOUT')
        return 'idle-timeout';
    if (value === 'CLIENT_CLOSED' || value === 'ORIGIN_CLOSED')
        return 'closed';
    return 'unknown';
}
