/** Why the host dropped a call of a WSL move. Telemetry sends these as they are. */
export const WSL_MOVE_HOST_DROP_VALUES = [
  // Orca's own bridge into the distro.
  'closed_by_orca',
  'distro_stopped',
  'distro_unverified',
  // Orca was still making sure that the distro runs when the connect gave up.
  'running_check_slow',
  'bridge_start_failed',
  'bridge_killed',
  'server_not_listening',
  // The host's own close.
  'host_stopping',
  'host_full',
  'host_refused',
  'message_too_large',
  'closed_by_host',
  // The socket, when neither side said why.
  'connect_timeout',
  'connect_refused',
  'connect_dropped',
  'connection_lost',
  'host_silent',
  'timeout_before_send',
  'reply_timeout',
  'busy',
  'other'
] as const

export type WslMoveHostDrop = (typeof WSL_MOVE_HOST_DROP_VALUES)[number]

/** What a `connect_timeout` was still waiting for. Telemetry sends these as they are. */
export const WSL_MOVE_CONNECT_WAIT_VALUES = [
  'bridge_slot',
  'running_check',
  // `wsl.exe`, or the shell in it, had not reached the server's port.
  'bridge_not_ready',
  'server_silent'
] as const

export type WslMoveConnectWait = (typeof WSL_MOVE_CONNECT_WAIT_VALUES)[number]

/** Where a move was when its host dropped a call. Telemetry sends these as they are. */
export const WSL_MOVE_DROP_STEP_VALUES = [
  'preview',
  'preparing',
  'pausing',
  'copying',
  'switching',
  'finishing'
] as const

export type WslMoveDropStep = (typeof WSL_MOVE_DROP_STEP_VALUES)[number]
