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
  'ssh:browseDir',
  'ssh:submitCredential',
  'runtimeEnvironments:retryConnectionsNow'
] as const

export const BACKEND_SSH_HOST_SEND_CHANNELS = [
  'ssh:state-changed',
  'ssh:target-removed',
  'ssh:port-forwards-changed',
  'ssh:credential-request',
  'ssh:credential-resolved'
] as const
