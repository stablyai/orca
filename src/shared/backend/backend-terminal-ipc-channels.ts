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
