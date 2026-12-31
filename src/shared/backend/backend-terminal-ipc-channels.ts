/** Row 5 invoke channels: terminal process identity, attach/spawn, inspection and restoration. */
export const BACKEND_TERMINAL_INVOKE_CHANNELS = [
  'pty:spawn',
  'pty:attachPane',
  'pty:moveLeafToNewTab',
  'pty:getAuthoritativeBufferSnapshotCapabilities',
  'pty:getGoneSessionIds',
  'pty:hasPty',
  'pty:hasChildProcesses',
  'pty:getForegroundProcess',
  'pty:inspectProcess',
  'pty:confirmForegroundProcess',
  'pty:confirmMouseTrackingStale',
  'pty:isPromptEditorOpen',
  'pty:isCodexOnSharedServer',
  'pty:disableCodexSharedServerAutoStart',
  'pty:stopCodexSharedServer',
  'pty:openedBeforeClaudeAccounts',
  'pty:claudeDiffPanelMayAutoOpen',
  'pty:getCwd',
  'pty:getSize',
  'pty:declarePendingPaneSerializer',
  'pty:settlePaneSerializer',
  'pty:clearPendingPaneSerializer',
  'pty:reportRendererSerializerReady',
  'pty:readNewerDaemonHeldScreen',
  'pty:reopenNewerDaemonTerminals',
  'pty:listSessions',
  'pty:getMainBufferSnapshot',
  'pty:getPlaceholderImages',
  'pty:sideEffectSnapshot',
  'pty:getRendererDeliveryDebugSnapshot',
  'pty:resetRendererDeliveryDebug',
  'pty:getTerminalAttention',
  'runtime:getTerminalFitOverrides',
  'runtime:getTerminalDrivers',
  'runtime:restoreTerminalFit'
] as const

export type BackendTerminalInvokeChannel = (typeof BACKEND_TERMINAL_INVOKE_CHANNELS)[number]

/** Row 5 fire-and-forget channels: running-work cancellation and terminal color attributes. */
export const BACKEND_TERMINAL_NOTIFY_CHANNELS = [
  'pty:cancelRunningWorkCheck',
  'pty:terminalViewAttributes'
] as const

export type BackendTerminalNotifyChannel = (typeof BACKEND_TERMINAL_NOTIFY_CHANNELS)[number]

/** Shared terminal daemon management and workspace port IPC channel lists. */
export const DAEMON_MANAGEMENT_BACKEND_IPC_CHANNELS = [
  'pty:management:listSessions',
  'pty:management:killAll',
  'pty:management:killOne',
  'pty:management:killOlderHostSessions',
  'pty:management:restart',
  'pty:management:macTccAttribution',
  'pty:management:severedDaemon',
  'pty:management:unkeptTerminals',
  'pty:management:confirmSilentRestart',
  'pty:management:restartSeveredDaemon',
  'pty:management:asyncIoHealth'
] as const

const DAEMON_MANAGEMENT_FOLDER_ACCESS_RESET_CHANNEL = 'pty:management:resetFolderAccess' as const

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
  ...DAEMON_MANAGEMENT_IPC_CHANNELS,
  ...WORKSPACE_PORT_IPC_CHANNELS
] as const

export const BACKEND_TERMINAL_SERVICE_HOST_SEND_CHANNELS = [
  WORKSPACE_PORT_ADVERTISED_URL_CHANGED_CHANNEL
] as const
