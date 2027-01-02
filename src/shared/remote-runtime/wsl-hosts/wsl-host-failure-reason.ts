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

/** How the saved server that is the distro's own Orca server got here. Telemetry sends these as they are. */
export const WSL_SHARED_SERVER_KIND_VALUES = ['ssh_managed', 'paired_link', 'other'] as const

export type WslSharedServerKind = (typeof WSL_SHARED_SERVER_KIND_VALUES)[number]

/** Where the command that got no answer ran: a shared shell, a wsl.exe of its own, or first one, then the other. */
export const WSL_HOST_HANG_WHERE_VALUES = ['reused_shell', 'own_process', 'both'] as const

/** How late its time limit fired. Anything but `on_time` means the PC slept or Orca was frozen. */
export const WSL_HOST_HANG_TIMER_VALUES = [
  'on_time',
  '5_60s_late',
  '1_10m_late',
  'gte_10m_late'
] as const

/**
 * The code WSL gave for a command it could not start, lower-cased. `other`: a code not listed here;
 * `none`: no code in its output. Telemetry sends these as they are.
 */
export const WSL_HOST_WSL_ERROR_VALUES = [
  'e_unexpected',
  'e_fail',
  'e_accessdenied',
  'e_outofmemory',
  'error_no_system_resources',
  'error_commitment_limit',
  'error_file_not_found',
  'error_path_not_found',
  'error_sharing_violation',
  'error_service_not_active',
  'hcs_e_terminated',
  'hcs_e_connection_timeout',
  'hcs_e_service_not_available',
  'hcs_e_hyperv_not_installed',
  'wsl_e_distro_not_found',
  'wsl_e_user_not_found',
  'wsl_e_vm_crashed',
  'wsl_e_vm_mode_invalid_state',
  'wsl_e_disk_corrupted',
  'wsl_e_virtual_machine_platform_required',
  'status_shutdown_in_progress',
  'rpc_s_call_failed',
  'rpc_s_server_unavailable',
  'rpc_e_disconnected',
  'wsaenotconn',
  'wsaeconnrefused',
  'wsaetimedout',
  'wsaenobufs',
  'other',
  'none'
] as const

export type WslHostWslError = (typeof WSL_HOST_WSL_ERROR_VALUES)[number]

export type WslHostHang = {
  where: (typeof WSL_HOST_HANG_WHERE_VALUES)[number]
  timer: (typeof WSL_HOST_HANG_TIMER_VALUES)[number]
}
