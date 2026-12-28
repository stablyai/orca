/** Why a WSL host could not be set up or reached. Telemetry sends these as they are. */
export const WSL_HOST_FAILURE_REASON_VALUES = [
  'node_download',
  'disk',
  'connect_timeout',
  'distro_start',
  'distro_stopped',
  'distro_missing',
  'distro_replaced',
  'distro_unsupported',
  'wsl_not_ready',
  'no_host',
  'no_answer',
  'not_connected',
  'switched_off',
  'server_files_missing',
  'runtime_failed',
  'server_start',
  'leftover_server',
  'update_waiting',
  'install_locked',
  'pairing',
  'contact_lost',
  'permission_denied',
  'command_failed',
  'interrupted',
  'destination_changed',
  'other'
] as const

export type WslHostFailureReason = (typeof WSL_HOST_FAILURE_REASON_VALUES)[number]
