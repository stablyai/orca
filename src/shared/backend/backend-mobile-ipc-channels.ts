export const BACKEND_MOBILE_IPC_INVOKE_CHANNELS = [
  'mobile:listNetworkInterfaces',
  'mobile:getPairingQR',
  'mobile:getRuntimePairingUrl',
  'mobile:listDevices',
  'mobile:listRuntimeAccessGrants',
  'mobile:revokeDevice',
  'mobile:revokeRuntimeAccess',
  'mobile:getWindowsFirewallStatus',
  'mobile:repairWindowsFirewall'
] as const

export const DESKTOP_MOBILE_IPC_CHANNELS = [
  'mobile:openWindowsNetworkSettings',
  'mobile:getRelayStatus'
] as const
