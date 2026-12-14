export const RUST_NATIVE_DAEMON_LAUNCH_DETAILS = [
  'spawn_failed',
  'exited_early',
  'connect_failed',
  'ping_failed',
  'private_host_active',
  'connect_timeout',
  'rpc_timeout',
  'adopt_failed',
  'export_incomplete',
  'staged_launch_failed',
  'rebind_failed',
  'other'
] as const

export type RustNativeDaemonLaunchDetail = (typeof RUST_NATIVE_DAEMON_LAUNCH_DETAILS)[number]
