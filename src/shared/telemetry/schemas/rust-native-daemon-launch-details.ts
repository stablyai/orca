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
  'chats_active',
  // Every address a daemon with chats could move to is taken.
  'chats_active_no_address',
  // macOS: every launchd slot of this protocol is held.
  'no_launch_slot',
  'spawns_in_flight',
  'other_clients_connected',
  'session_transitioning',
  'export_declined',
  'staged_launch_failed',
  'staged_launch_timeout',
  'staged_launch_bootstrap_refused',
  'staged_launch_prepare_failed',
  'staged_launch_exited_early',
  'rebind_failed',
  'other'
] as const

export type RustNativeDaemonLaunchDetail = (typeof RUST_NATIVE_DAEMON_LAUNCH_DETAILS)[number]
