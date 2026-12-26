/** Shared terminal daemon management and workspace port IPC channel lists. */

export const DAEMON_MANAGEMENT_BACKEND_IPC_CHANNELS = [
  'pty:management:listSessions',
  'pty:management:killAll',
  'pty:management:killOne',
  'pty:management:killOlderHostSessions',
  'pty:management:restart',
  'pty:management:macTccAttribution',
  'pty:management:severedDaemon',
  'pty:management:restartSeveredDaemon',
  'pty:management:asyncIoHealth'
] as const

export const DAEMON_MANAGEMENT_FOLDER_ACCESS_RESET_CHANNEL =
  'pty:management:resetFolderAccess' as const

export const DAEMON_MANAGEMENT_IPC_CHANNELS = [
  ...DAEMON_MANAGEMENT_BACKEND_IPC_CHANNELS,
  DAEMON_MANAGEMENT_FOLDER_ACCESS_RESET_CHANNEL
] as const

export const WORKSPACE_PORT_IPC_CHANNELS = [
  'workspacePorts:scan',
  'workspacePorts:kill',
  'workspacePorts:probePage'
] as const

export const WORKSPACE_PORT_ADVERTISED_URL_CHANGED_CHANNEL =
  'workspacePorts:advertised-url-changed' as const

export const BACKEND_TERMINAL_SERVICE_IPC_INVOKE_CHANNELS = [
  ...DAEMON_MANAGEMENT_BACKEND_IPC_CHANNELS,
  ...WORKSPACE_PORT_IPC_CHANNELS
] as const

export const BACKEND_TERMINAL_SERVICE_HOST_SEND_CHANNELS = [
  WORKSPACE_PORT_ADVERTISED_URL_CHANGED_CHANNEL
] as const
