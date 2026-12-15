import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import {
  RuntimeRpcEnvelopeSchema,
  type RuntimeRpcFailure,
  type RuntimeRpcResponse
} from '../remote-runtime/rpc/runtime-rpc-envelope'
import type { BackendChannelLimits } from './backend-port-rpc-limits'
import { BACKEND_INTEGRATION_IPC_INVOKE_CHANNELS } from './backend-integration-ipc-channels'

/** Single error code returned when a forwarded desktop runtime call or stream loses its backend. */
export const BACKEND_RUNTIME_UNAVAILABLE_CODE = 'backend_unavailable'

export const BACKEND_RUNTIME_CALL_METHOD = 'runtime-call.dispatch'
export const BACKEND_RUNTIME_SUBSCRIBE_METHOD = 'runtime-subscribe.start'
export const BACKEND_RUNTIME_STREAM_EVENT_METHOD = 'runtime-stream.event'
export const BACKEND_RUNTIME_CLEANUP_CONNECTION_METHOD = 'runtime-cleanup.connection'
export const BACKEND_RUNTIME_TERMINAL_INVOKE_METHOD = 'runtime-terminal.invoke'
export const BACKEND_RUNTIME_TERMINAL_NOTIFY_METHOD = 'runtime-terminal.notify'
export const BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD = 'runtime-ipc.invoke'
export const BACKEND_RUNTIME_CORE_IPC_NOTIFY_METHOD = 'runtime-ipc.notify'
export const BACKEND_RUNTIME_CORE_IPC_HOST_METHOD = 'runtime-ipc.host'
export const BACKEND_RUNTIME_JIRA_IMAGE_METHOD = 'runtime-ipc.jiraImage'

/** Row 5 invoke channels: terminal process identity, attach/spawn, inspection and restoration. */
export const BACKEND_TERMINAL_INVOKE_CHANNELS = [
  'pty:spawn',
  'pty:attachPane',
  'pty:getAuthoritativeBufferSnapshotCapabilities',
  'pty:getGoneSessionIds',
  'pty:hasPty',
  'pty:hasChildProcesses',
  'pty:getForegroundProcess',
  'pty:inspectProcess',
  'pty:confirmForegroundProcess',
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

export const BACKEND_CATALOG_IPC_INVOKE_CHANNELS = (
  [
    ['repos:list', 'repos:listWslMoved', 'repos:listHostCatalogSnapshots'],
    ['repos:add', 'repos:create', 'repos:update', 'repos:removeForHost'],
    ['repos:reorder', 'repos:reorderForHost', 'repos:isGitAvailable'],
    ['repos:clone', 'repos:checkCloneTarget', 'repos:cloneAbort'],
    ['repos:getDefaultCreateProjectParent', 'repos:getBaseRefDefault'],
    ['repos:searchBaseRefs', 'repos:searchBaseRefDetails'],
    ['projects:list', 'projects:create', 'projects:deleteStandalone', 'projects:update'],
    ['projects:getMultiRepoStatus', 'projects:getCompanionFileDiff', 'projects:probeMemberPath'],
    ['projects:listSecretBindings', 'projects:checkSecretsReadiness'],
    ['projects:setSecretBinding', 'projects:deleteSecretBinding'],
    ['projects:commitCompanionMember', 'projects:pushCompanionMember'],
    ['projectHostSetups:list', 'projectHostSetups:create', 'projectHostSetups:setupExistingFolder'],
    ['projectHostSetups:update', 'projectHostSetups:delete'],
    ['projectGroups:list', 'projectGroups:create', 'projectGroups:delete'],
    ['projectGroups:update', 'projectGroups:updateMany', 'projectGroups:moveProject'],
    ['projectGroups:scanNested', 'projectGroups:cancelNestedScan', 'projectGroups:importNested'],
    ['projectGroups:checkHooks', 'projectGroups:upgradeToMultiRepoProject'],
    ['folderWorkspaces:list', 'folderWorkspaces:get', 'folderWorkspaces:getPathStatus'],
    ['folderWorkspaces:create', 'folderWorkspaces:update', 'folderWorkspaces:delete'],
    ['sparsePresets:list', 'sparsePresets:save', 'sparsePresets:remove']
  ] as const
).flat()

export const BACKEND_CORE_IPC_INVOKE_CHANNELS = [
  ...BACKEND_CATALOG_IPC_INVOKE_CHANNELS,
  'stats:summary',
  'automations:listExternalManagerForOwner',
  'automations:runExternalActionForOwner',
  'automations:retainExternalScopes',
  'automations:snapshotWorkspaceName',
  'hooks:check',
  'hooks:readIssueCommand',
  'hooks:writeIssueCommand',
  'hooks:inspectSetupScriptImports',
  'aiVault:listSessions',
  'aiVault:resolveSessionTitles',
  'aiVault:cancelListSessions',
  'aiVault:prepareSessionResume',
  'aiVault:prepareSessionHandoff',
  'aiVault:listSubagentSessions',
  'aiVault:getFirstUserPrompt',
  'aiVault:deleteSession',
  'aiVault:searchSessions',
  'aiVault:searchStatus',
  'aiVault:setSearchEnabled',
  'aiVault:clearSearchIndex',
  'aiVault:getScanProgress',
  'agentStatus:getSnapshot',
  'agentStatus:inferInterrupt',
  'agentStatus:inferQuestionAnswered',
  'agentStatus:hasVerifiableAgentProcess',
  'agentStatus:getMigrationUnsupportedSnapshot',
  'agentStatus:hasRestartOffers',
  ...BACKEND_INTEGRATION_IPC_INVOKE_CHANNELS
] as const

export type BackendCoreIpcInvokeChannel = (typeof BACKEND_CORE_IPC_INVOKE_CHANNELS)[number]

/** One-way notify channels forwarded from Electron main to the desktop backend. */
export const BACKEND_CORE_IPC_NOTIFY_CHANNELS = [
  'agentStatus:drop',
  'agentStatus:reconcileEndedProcess',
  'agentStatus:dropByTabPrefix',
  'agentStatus:retirePaneAuthority',
  'agentStatus:restorePaneAuthority',
  'agentStatus:transferPaneAuthority',
  'agentStatus:listVerdicts'
] as const

export type BackendCoreIpcNotifyChannel = (typeof BACKEND_CORE_IPC_NOTIFY_CHANNELS)[number]

const CATALOG_BROADCASTS = ['repos:changed', 'sparsePresets:changed', 'worktrees:changed'] as const
export function isCatalogBroadcast(
  channel: string
): channel is (typeof CATALOG_BROADCASTS)[number] {
  return CATALOG_BROADCASTS.some((name) => name === channel)
}

/** Allow-listed renderer push channels the backend may ask main to deliver via `runtime-ipc.host`. */
export const BACKEND_CORE_IPC_HOST_SEND_CHANNELS = [
  ...CATALOG_BROADCASTS,
  'repos:clone-progress',
  'projectGroups:scanNestedProgress',
  'aiVault:scanProgress',
  'aiVault:scanPartialSessions',
  'gh:prRefreshEvent',
  'gh:workItemMutated',
  'agentStatus:set',
  'agentStatus:clear',
  'agentStatus:migrationUnsupported',
  'agentStatus:migrationUnsupportedClear',
  'agentStatus:legacyWorkerTerminalRecovery',
  'agentStatus:restartOffersChanged',
  'agentStatus:awakeLease'
] as const

export type BackendCoreIpcHostSendChannel = (typeof BACKEND_CORE_IPC_HOST_SEND_CHANNELS)[number]

export const BACKEND_DOCUMENT_RPC_LIMITS: BackendChannelLimits = {
  channels: { pty: 64, terminalPreview: 32 },
  requestsPerSecond: { pty: 1024, terminalPreview: 512 }
}

/** Isolated per-channel concurrency budgets for the runtime control port so streams never starve unary calls or secrets. */
export const BACKEND_RUNTIME_RPC_LIMITS: BackendChannelLimits = {
  channels: {
    'runtime-call': 256,
    'runtime-subscribe': 256,
    'runtime-stream': 256,
    'runtime-cleanup': 64,
    'runtime-terminal': 256,
    'runtime-ipc': 256,
    secrets: 64
  }
}

export const BackendRuntimeCallParamsSchema = lazyZodSchema(() =>
  z
    .object({
      method: z.string().min(1).max(256),
      params: z.unknown().optional(),
      connectionId: z.string().min(1).max(256),
      orchestration: z
        .object({
          contractVersion: z.number().int().nonnegative(),
          requestId: z.string().min(1).max(256)
        })
        .strip()
        .optional()
    })
    .strip()
)
export type BackendRuntimeCallParams = z.infer<typeof BackendRuntimeCallParamsSchema>

export const BackendRuntimeSubscribeParamsSchema = lazyZodSchema(() =>
  z
    .object({
      subscriptionId: z.string().min(1).max(256),
      method: z.string().min(1).max(256),
      params: z.unknown().optional(),
      connectionId: z.string().min(1).max(256)
    })
    .strip()
)
export type BackendRuntimeSubscribeParams = z.infer<typeof BackendRuntimeSubscribeParamsSchema>

export const BackendRuntimeStreamEventParamsSchema = lazyZodSchema(() =>
  z
    .object({
      connectionId: z.string().min(1).max(256),
      subscriptionId: z.string().min(1).max(256),
      response: RuntimeRpcEnvelopeSchema
    })
    .strip()
)
export type BackendRuntimeStreamEventParams = {
  connectionId: string
  subscriptionId: string
  response: RuntimeRpcResponse<unknown>
}

export const BackendRuntimeCleanupConnectionParamsSchema = lazyZodSchema(() =>
  z
    .object({
      connectionId: z.string().min(1).max(256),
      senderId: z.number().int().nonnegative().optional()
    })
    .strip()
)

export const BackendRuntimeTerminalInvokeParamsSchema = lazyZodSchema(() =>
  z.object({
    channel: z.enum(BACKEND_TERMINAL_INVOKE_CHANNELS),
    args: z.array(z.unknown()).max(4),
    senderId: z.number().int().nonnegative(),
    resourceViewVisible: z.boolean().optional(),
    isMainWindow: z.boolean().optional()
  })
)
export type BackendRuntimeTerminalInvokeParams = z.infer<
  typeof BackendRuntimeTerminalInvokeParamsSchema
>

function ipcParams<const T extends readonly string[]>(channels: T) {
  return lazyZodSchema(() =>
    z.object({
      channel: z.enum(channels),
      args: z.array(z.unknown()).max(4),
      senderId: z.number().int().nonnegative()
    })
  )
}
export const BackendRuntimeTerminalNotifyParamsSchema = ipcParams(BACKEND_TERMINAL_NOTIFY_CHANNELS)
export type BackendRuntimeTerminalNotifyParams = z.infer<
  typeof BackendRuntimeTerminalNotifyParamsSchema
>
export const BackendRuntimeCoreIpcInvokeParamsSchema = ipcParams(BACKEND_CORE_IPC_INVOKE_CHANNELS)
export type BackendRuntimeCoreIpcInvokeParams = z.infer<
  typeof BackendRuntimeCoreIpcInvokeParamsSchema
>
export const BackendRuntimeCoreIpcNotifyParamsSchema = ipcParams(BACKEND_CORE_IPC_NOTIFY_CHANNELS)
export type BackendRuntimeCoreIpcNotifyParams = z.infer<
  typeof BackendRuntimeCoreIpcNotifyParamsSchema
>

export const JiraImageGrantSnapshotSchema = lazyZodSchema(() =>
  z
    .object({
      reference: z.string().uuid(),
      siteId: z.string().min(1).max(256),
      meta: z
        .object({
          id: z.string().min(1).max(256),
          filename: z.string().max(1024),
          mimeType: z.string().min(1).max(128),
          size: z.number().nonnegative(),
          contentUrl: z.string().max(4096).optional()
        })
        .strip(),
      expiresAt: z.number().finite()
    })
    .strip()
)
export type JiraImageGrantSnapshot = z.infer<typeof JiraImageGrantSnapshotSchema>

export const BackendRuntimeJiraImageParamsSchema = lazyZodSchema(() =>
  z
    .object({ reference: z.string().uuid(), fallback: JiraImageGrantSnapshotSchema.optional() })
    .strip()
)

export const BackendRuntimeJiraImageResultSchema = lazyZodSchema(() =>
  z
    .object({ mimeType: z.string().min(1).max(128), dataBase64: z.string() })
    .strip()
    .nullable()
)
export type BackendRuntimeJiraImageResult = z.infer<typeof BackendRuntimeJiraImageResultSchema>

export const BackendRuntimeCoreIpcHostParamsSchema = lazyZodSchema(() =>
  z.discriminatedUnion('op', [
    z.object({
      op: z.literal('send'),
      senderId: z.number().int().nonnegative().nullable(),
      channel: z.enum(BACKEND_CORE_IPC_HOST_SEND_CHANNELS),
      args: z.array(z.unknown()).max(4)
    }),
    z.object({ op: z.literal('trash'), path: z.string().min(1) }),
    z.object({
      op: z.literal('jiraGrant'),
      grants: z.array(JiraImageGrantSnapshotSchema).max(2048)
    }),
    z.object({
      op: z.literal('proxySettings'),
      httpProxyUrl: z.string().max(2048).nullable().optional(),
      httpProxyBypassRules: z.string().max(16_384).nullable().optional()
    })
  ])
)
export type BackendRuntimeCoreIpcHostParams = z.infer<typeof BackendRuntimeCoreIpcHostParamsSchema>

export function backendRuntimeUnavailableResponse(id: string, message: string): RuntimeRpcFailure {
  return {
    id,
    ok: false,
    error: { code: BACKEND_RUNTIME_UNAVAILABLE_CODE, message },
    _meta: { runtimeId: null }
  }
}
