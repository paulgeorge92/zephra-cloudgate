export const warpProfileFlags = {
  allow_mode_switch: 'Allow mode switching',
  allow_updates: 'Show client update notifications',
  allowed_to_leave: 'Allow leaving the organization',
  switch_locked: 'Lock the WARP switch',
  uninstall_protection: 'Require Windows uninstall code',
  enable_device_credential_authentication: 'Enable Entra device authentication',
  disable_auto_fallback: 'Disable automatic DNS fallback',
  exclude_office_ips: 'Exclude Microsoft 365 IPs',
  register_interface_ip_with_dns: 'Register WARP interface IP with DNS',
  sccm_vpn_boundary_support: 'Enable Windows SCCM VPN boundary support',
  enable_netbt: 'Enable NetBIOS over TCP/IP',
} as const;

export const warpProfileNumbers = {
  auto_connect: 'Auto-connect delay (seconds)',
  captive_portal: 'Captive portal timeout (seconds)',
  lan_allow_minutes: 'Local network access duration (minutes)',
  lan_allow_subnet_size: 'Local network subnet size',
} as const;

export const deviceProfileTags = {
  warp: 'cloudgate-warp-profile',
  browser_extension: 'cloudgate-browser-profile',
} as const;
