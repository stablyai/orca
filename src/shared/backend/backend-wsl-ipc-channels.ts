export const BACKEND_WSL_DISTRO_LAUNCHED_NOTIFY_CHANNEL = 'wsl:distroLaunched' as const

export const WSL_HOST_HANDLER_CHANNELS = [
  'wslHosts:listDistros',
  'wslHosts:add',
  'wslHosts:remove',
  'wslHosts:connect',
  'wslHosts:getStatuses',
  'wslHosts:setVisibleWork',
  'wslHosts:focusHost',
  'wslHosts:getCapability',
  'wslHosts:getConnectOnLaunch',
  'wslHosts:setConnectOnLaunch'
] as const

export const WSL_HOST_PUSH_CHANNELS = [
  'wslHosts:statusChanged',
  'wslHosts:capabilityChanged',
  'wslHosts:addProgress'
] as const

export const WSL_MOVE_CALLS = [
  'wslMove:listPendingRendererRewrites',
  'wslMove:recordStoreRewritten',
  'wslMove:preview',
  'wslMove:start',
  'wslMove:cancel',
  'wslMove:listUnfinished',
  'wslMove:isRunning',
  'wslMove:distroRegistrations',
  'wslMove:listKeptEdits',
  'wslMove:listStayedWorkspaces',
  'wslMove:repairWindowsGitWorktrees',
  'wslMoveOrchestrator:list',
  'wslMoveOrchestrator:projectOpened',
  'wslMoveOrchestrator:userAction',
  'wslMoveOrchestrator:answerSleptPanes',
  'wslMoveOrchestrator:sleptPanesReady'
] as const
