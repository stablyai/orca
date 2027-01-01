export const EPHEMERAL_VM_IPC_CHANNELS = [
  'ephemeralVm:listRecipes',
  'ephemeralVm:listRecipeCatalog',
  'ephemeralVm:doctor',
  'ephemeralVm:provision',
  'ephemeralVm:cancelProvision',
  'ephemeralVm:publishPendingCheckouts',
  'ephemeralVm:listPendingCheckouts',
  'ephemeralVm:listCredentialEnvNames',
  'ephemeralVm:listRuntimes',
  'ephemeralVm:attachWorkspace',
  'ephemeralVm:cleanup',
  'ephemeralVm:stopCleanup',
  'ephemeralVm:forgetRuntime',
  'ephemeralVm:getCleanupCommand'
] as const

export const BACKEND_EPHEMERAL_VM_INVOKES = [
  ...EPHEMERAL_VM_IPC_CHANNELS,
  'ephemeralVm:resumeWorkspace',
  'ephemeralVm:suspendWorkspace'
] as const

export const BACKEND_EPHEMERAL_VM_PUSHES = [
  'ephemeralVm:runtimesChanged',
  'ephemeralVm:pendingCheckoutsChanged',
  'ephemeralVm:provisionEvent'
] as const

export const BACKEND_EPHEMERAL_VM_WRITES = [
  'ephemeralVm:cleanup',
  'ephemeralVm:stopCleanup',
  'ephemeralVm:attachWorkspace',
  'ephemeralVm:forgetRuntime',
  'ephemeralVm:suspendWorkspace'
] as const
