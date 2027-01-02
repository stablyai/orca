/** Renderer requests the SSH application serves; the desktop adapter registers each one. */
export const SSH_APPLICATION_REQUESTS = [
  'ssh:listTargets',
  'ssh:listRemovedTargetLabels',
  'ssh:addTarget',
  'ssh:updateTarget',
  'ssh:removeTarget',
  'ssh:checkRemoveTarget',
  'ssh:removeTargetWithProjects',
  'ssh:importConfig',
  'ssh:listConfigHosts',
  'ssh:resolveConfigHost',
  'ssh:connect',
  'ssh:disconnect',
  'ssh:getState',
  'ssh:needsPassphrasePrompt',
  'ssh:testConnection',
  'ssh:addPortForward',
  'ssh:ensurePortForward',
  'ssh:updatePortForward',
  'ssh:removePortForward',
  'ssh:listPortForwards',
  'ssh:listUnrestoredPortForwards',
  'ssh:removeSavedPortForward',
  'ssh:listDetectedPorts'
] as const

export const BACKEND_SSH_IPC_INVOKE_CHANNELS = [
  ...SSH_APPLICATION_REQUESTS,
  'plainSsh:open',
  'legacyRelayBridge:listPanes',
  'legacyRelayBridge:attach',
  'legacyRelayBridge:close',
  'sharedBotHosts:list',
  'sharedBotHosts:sendAgain',
  'sharedBotHosts:accept',
  'sharedBotHosts:decline',
  'sharedBotHosts:dialHeldNow',
  'sharedBotHosts:setSidebarOrder',
  'sharedBotHosts:removeEnded',
  'ssh:browseDir',
  'ssh:submitCredential',
  'runtimeEnvironments:list',
  'runtimeEnvironments:desktopCreatedChatIds',
  'runtimeEnvironments:addFromPairingCode',
  'runtimeEnvironments:verifyAndAddFromPairingCode',
  'runtimeEnvironments:repairFromPairingCode',
  'runtimeEnvironments:resolve',
  'runtimeEnvironments:bindTeammateView',
  'runtimeEnvironments:remove',
  'runtimeEnvironments:disconnect',
  'runtimeEnvironments:connect',
  'runtimeEnvironments:prepareBrowserClientHostPlacement',
  'runtimeEnvironments:listPortForwards',
  'runtimeEnvironments:addPortForward',
  'runtimeEnvironments:updatePortForward',
  'runtimeEnvironments:removePortForward',
  'runtimeEnvironments:ensurePortForward',
  'runtimeEnvironments:wslHostSharesLoopback',
  'runtimeEnvironments:endPortForwardSession',
  'runtimeEnvironments:takeRestoredPortForwardMoves',
  'runtimeEnvironments:getStatus',
  'runtimeEnvironments:getStatusSnapshots',
  'runtimeEnvironments:listRelayedWslHosts',
  'runtimeEnvironments:call',
  'runtimeEnvironments:linkSshAccess',
  'runtimeEnvironments:unlinkSshAccess',
  'runtimeEnvironments:deployOrcad',
  'runtimeEnvironments:getOrcadStatus',
  'runtimeEnvironments:updateOrcad',
  'runtimeEnvironments:rollbackOrcad',
  'runtimeEnvironments:recoverOrcad',
  'runtimeEnvironments:restartOrcad',
  'runtimeEnvironments:reclaimOrcadStaleLock',
  'runtimeEnvironments:stopOrcad',
  'runtimeEnvironments:cancelOrcadStop',
  'runtimeEnvironments:forgetOrcad',
  'runtimeEnvironments:convertSshHostToManagedOrcad',
  'runtimeEnvironments:listPendingOrcadMigrations',
  'runtimeEnvironments:previewOrcadDeltaMove',
  'runtimeEnvironments:moveOrcadDelta',
  'runtimeEnvironments:keepOrcadServerVersion',
  'runtimeEnvironments:allowOrcadMoveLeavingBehind',
  'runtimeEnvironments:retryConnectionsNow'
] as const

export const SSH_TERMINAL_INPUT = [
  'plainSsh:write',
  'plainSsh:resize',
  'plainSsh:close',
  'plainSsh:ack',
  'legacyRelayBridge:write',
  'legacyRelayBridge:resize',
  'legacyRelayBridge:setOutputPaused',
  'legacyRelayBridge:detach'
] as const

export const SSH_TERMINAL_OUTPUT = [
  'plainSsh:event',
  'legacyRelayBridge:data',
  'legacyRelayBridge:replay',
  'legacyRelayBridge:exit',
  'legacyRelayBridge:panes'
] as const

export const BACKEND_SSH_HOST_SEND_CHANNELS = [
  ...SSH_TERMINAL_OUTPUT,
  'sharedBotHosts:changed',
  'session:pure-client-frozen-changed',
  'ssh:state-changed',
  'ssh:target-removed',
  'ssh:port-forwards-changed',
  'ssh:credential-request',
  'ssh:credential-resolved',
  'runtimeEnvironments:catalogChanged',
  'runtimeEnvironments:relayedWslHostListStale',
  'runtimeEnvironments:portForwardsChanged',
  'runtimeEnvironments:statusChanged',
  'runtimeEnvironments:sharedControlDiagnostics'
] as const

export type SshTerminalStream = (id: number) =>
  | {
      signal: AbortSignal
      send(frame: { t: 'push'; c: string; p: unknown[] }): boolean
    }
  | undefined
