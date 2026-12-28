import { backendRoleMessages } from './backend-service-constants'
import type { BACKEND_GIT_IPC_INVOKE_CHANNELS } from './backend-filesystem-ipc-channels'

export const BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD = 'runtime-ipc.invoke'
export const BACKEND_RUNTIME_UNAVAILABLE_CODE = 'backend_unavailable'

const invokes = new Set<string>([
  'git:status',
  'git:cancelStatus',
  'git:submoduleStatus',
  'git:checkIgnored',
  'git:findHugeFoldersToIgnore',
  'git:conflictOperation',
  'git:mutationInFlight',
  'git:diff',
  'git:refs',
  'git:history',
  'git:blame',
  'git:atRiskLocalFiles',
  'git:cancelAtRiskLocalFiles',
  'git:rebaseAutoStash',
  'git:branchCompare',
  'git:commitCompare',
  'git:upstreamStatus',
  'git:branchDiff',
  'git:commitDiff',
  'git:remoteFileUrl',
  'git:remoteCommitUrl'
] satisfies (typeof BACKEND_GIT_IPC_INVOKE_CHANNELS)[number][])

export function isDocumentInvokeChannel(channel: unknown): boolean {
  return typeof channel === 'string' && invokes.has(channel)
}

const unavailableMessages = new Set([
  ...Object.values(backendRoleMessages('runtime')),
  'Orca disconnected. Try again after it reconnects.'
])

export function coreIpcError(error: unknown): unknown {
  if (error instanceof Error && unavailableMessages.has(error.message)) {
    return Object.assign(new Error(`${BACKEND_RUNTIME_UNAVAILABLE_CODE}: ${error.message}`), {
      code: BACKEND_RUNTIME_UNAVAILABLE_CODE
    })
  }
  return error
}
