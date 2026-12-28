import type { RpcMethodName } from '../rpc-contract/rpc-params-catalog.generated'
import type { RuntimeRpcFailure } from '../remote-runtime/rpc/runtime-rpc-envelope'
import { backendRoleMessages } from './backend-service-constants'
import type {
  BACKEND_FILESYSTEM_IPC_INVOKE_CHANNELS,
  BACKEND_FILESYSTEM_HOST_SEND_CHANNELS
} from './backend-filesystem-ipc-channels'
import type {
  BACKEND_NATIVE_CHAT_IPC_INVOKE_CHANNELS,
  BACKEND_NATIVE_CHAT_HOST_SEND_CHANNELS
} from './backend-native-chat-ipc-channels'

export const BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD = 'runtime-control.notify'
export const BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD = 'runtime-ipc.invoke'
export const BACKEND_RUNTIME_UNAVAILABLE_CODE = 'backend_unavailable'

export const BACKEND_RUNTIME_CALL_METHOD = 'runtime-call.dispatch'
export const BACKEND_RUNTIME_SUBSCRIBE_METHOD = 'runtime-subscribe.start'

const reads: ReadonlySet<string> = new Set<RpcMethodName>([
  'status.get',
  'agentSession.history',
  'agentSession.item',
  'agentSession.currentRequests',
  'agentSession.conversationOutline',
  'agentSession.find',
  'session.tabs.listAll',
  'bots.list',
  'automation.list'
])

// The subscription API also carries cancellable one-shot calls, including writes.
const streams: ReadonlySet<string> = new Set<RpcMethodName>([
  'agentSession.subscribe',
  'agentSession.subscribeStatus',
  'agentSession.subscribeTurnCompletions',
  'agentSession.subscribeAvailability',
  'layout.subscribe',
  'session.tabs.subscribe',
  'session.tabs.subscribeAll',
  'orchestration.workerDockSubscribe',
  'orchestration.workerApprovalsSubscribe',
  'terminal.subscribeClaudeAgentViews',
  'managedRuntime.subscribe',
  'agentCliUpdate.subscribe',
  'accounts.subscribe',
  'accounts.antigravityChatSignInSubscribe',
  'accounts.antigravityLoginSubscribe'
])

export function isDocumentRuntimeMethod(operation: string, method: unknown): boolean {
  if (typeof method !== 'string') {
    return false
  }
  return (
    (operation === BACKEND_RUNTIME_CALL_METHOD && reads.has(method)) ||
    (operation === BACKEND_RUNTIME_SUBSCRIBE_METHOD && (streams.has(method) || reads.has(method)))
  )
}

export function backendRuntimeUnavailableResponse(id: string, message: string): RuntimeRpcFailure {
  return {
    id,
    ok: false,
    error: { code: BACKEND_RUNTIME_UNAVAILABLE_CODE, message },
    _meta: { runtimeId: null }
  }
}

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
  'git:remoteCommitUrl',
  'git:setStatusUpstreamRefWatch',
  'fs:watchWorktree',
  'fs:unwatchWorktree',
  'fs:watchFile',
  'fs:unwatchFile',
  'fs:readFileChunk',
  'fs:readDir',
  'fs:readFile',
  'fs:readPreviewRange',
  'fs:listMarkdownDocuments',
  'fs:stat',
  'fs:canWatchLinkedFolder',
  'fs:findSymlinkBelowRoot',
  'fs:resolveSymlinkedFiles',
  'fs:pathsExist',
  'fs:pathExists',
  'fs:listFiles',
  'fs:cancelListFiles',
  'fs:search',
  'fs:cancelSearch',
  'fs:readLocalLogTail',
  'fs:startLocalLogTail',
  'fs:stopLocalLogTail',
  'nativeChat:readSession',
  'nativeChat:resolveGrokTranscriptPath',
  'nativeChat:conversationNameFailureOutput'
] satisfies (
  | (typeof BACKEND_FILESYSTEM_IPC_INVOKE_CHANNELS)[number]
  | (typeof BACKEND_NATIVE_CHAT_IPC_INVOKE_CHANNELS)[number]
)[])

const pushes = new Set<string>([
  'fs:changed',
  'fs:watchPaused',
  'fs:fileChanged',
  'fs:localLogTailChanged',
  'nativeChat:appended'
] satisfies (
  | (typeof BACKEND_FILESYSTEM_HOST_SEND_CHANNELS)[number]
  | (typeof BACKEND_NATIVE_CHAT_HOST_SEND_CHANNELS)[number]
)[])

export function isDocumentInvokeChannel(channel: unknown): boolean {
  return typeof channel === 'string' && invokes.has(channel)
}

export function isDocumentNotifyChannel(channel: unknown): boolean {
  return channel === 'nativeChat:subscribe' || channel === 'nativeChat:unsubscribe'
}

export function isDocumentPushChannel(channel: string): boolean {
  return pushes.has(channel)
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
