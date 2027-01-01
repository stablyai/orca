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
  // Refusals, not failures: the distro's server is paired here as another server, or already added.
  'ssh_managed',
  'already_added',
  'other'
] as const

export type WslHostFailureReason = (typeof WSL_HOST_FAILURE_REASON_VALUES)[number]

/** The step a host's set-up or connect failed in. Telemetry sends these as they are. */
export const WSL_HOST_FAILED_STEP_VALUES = [
  'key_read',
  'running_check',
  'prepare',
  'host_facts',
  'recovery',
  // The check in `recovery` that kept Orca from using a server it has no record of.
  'adopt_version',
  'adopt_no_readiness',
  'adopt_too_old',
  'adopt_other_process',
  'adopt_build',
  'adopt_unhealthy',
  'adopt_record_changed',
  'adopt_pending',
  'adopt_server_changed',
  'adopt_locked',
  'install_check',
  'launch',
  'readiness',
  'prune',
  'pairing'
] as const

export type WslHostFailedStep = (typeof WSL_HOST_FAILED_STEP_VALUES)[number]
