import {
  BACKEND_FILESYSTEM_HOST_SEND_CHANNELS,
  BACKEND_FILESYSTEM_IPC_INVOKE_CHANNELS
} from './backend-filesystem-ipc-channels'
import {
  BACKEND_NATIVE_CHAT_HOST_SEND_CHANNELS,
  BACKEND_NATIVE_CHAT_IPC_INVOKE_CHANNELS
} from './backend-native-chat-ipc-channels'
import {
  BACKEND_NOTEBOOK_HOST_SEND_CHANNELS,
  NOTEBOOK_IPC_CHANNELS
} from './backend-notebook-ipc-channels'
import {
  BACKEND_CATALOG_IPC_INVOKE_CHANNELS,
  CATALOG_BROADCASTS
} from './backend-worktree-ipc-channels'
import { OWNERSHIP_CREATED_ELSEWHERE_CHANNEL } from '../window-ownership/window-ownership-contracts'
import { BACKEND_MOBILE_IPC_INVOKE_CHANNELS } from './backend-mobile-ipc-channels'
import { MOBILE_RELAY_STATUSES } from '../remote-runtime/relay/mobile-relay-status'
import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import {
  RuntimeRpcEnvelopeSchema,
  type RuntimeRpcFailure
} from '../remote-runtime/rpc/runtime-rpc-envelope'
import { BACKEND_INTEGRATION_IPC_INVOKE_CHANNELS } from './backend-integration-ipc-channels'
import {
  BACKEND_LOCAL_TOOLS_HOST_SEND_CHANNELS,
  BACKEND_LOCAL_TOOLS_IPC_INVOKE_CHANNELS
} from './backend-local-tools-ipc-channels'
import {
  BACKEND_DESKTOP_STATE_HOST_SEND_CHANNELS,
  BACKEND_DESKTOP_STATE_IPC_INVOKE_CHANNELS
} from './backend-desktop-state-ipc-channels'
import {
  BACKEND_ORCA_PROFILES_HOST_SEND_CHANNELS,
  BACKEND_ORCA_PROFILES_IPC_INVOKE_CHANNELS
} from './backend-orca-profiles-ipc-channels'
import { BACKEND_SKILLS_IPC_INVOKE_CHANNELS } from './backend-skills-ipc-channels'
import { BACKEND_WINDOW_GRAPH_IPC_INVOKE_CHANNELS } from './backend-window-graph-ipc-channels'
import {
  BACKEND_TERMINAL_INVOKE_CHANNELS,
  BACKEND_TERMINAL_NOTIFY_CHANNELS,
  BACKEND_TERMINAL_SERVICE_HOST_SEND_CHANNELS,
  BACKEND_TERMINAL_SERVICE_IPC_INVOKE_CHANNELS
} from './backend-terminal-ipc-channels'
import { BACKEND_WINDOW_RELAY_HOST_SEND_CHANNELS } from './backend-window-relay-channels'
import {
  BACKEND_WINDOW_HOST_CORE_CHANNEL,
  BackendWindowHostActionSchema
} from './backend-window-host-contract'
import {
  BACKEND_DESKTOP_CORE_CHANNEL,
  BACKEND_RENDERER_NOTIFY_CHANNELS,
  BACKEND_RUNTIME_CONTROL_NOTIFY_CHANNELS,
  BACKEND_SHUTDOWN_CHECKPOINT_CHANNEL,
  backendIpcInvokeParamsSchema,
  backendIpcNotifyParamsSchema,
  isBackendRuntimeControlInvokeChannel
} from './backend-control-lane'

/** Single error code returned when a forwarded desktop runtime call or stream loses its backend. */
export const BACKEND_RUNTIME_UNAVAILABLE_CODE = 'backend_unavailable'

export const BACKEND_RUNTIME_CALL_METHOD = 'runtime-call.dispatch'
export const BACKEND_RUNTIME_SUBSCRIBE_METHOD = 'runtime-subscribe.start'
export const BACKEND_RUNTIME_STREAM_EVENT_METHOD = 'runtime-stream.event'
export const BACKEND_RUNTIME_CLEANUP_CONNECTION_METHOD = 'runtime-cleanup.connection'
export const BACKEND_RUNTIME_TERMINAL_INVOKE_METHOD = 'runtime-terminal.invoke'
export const BACKEND_RUNTIME_TERMINAL_NOTIFY_METHOD = 'runtime-terminal.notify'
export const BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD = 'runtime-ipc.invoke'
export const BACKEND_RUNTIME_CORE_IPC_HOST_METHOD = 'runtime-ipc.host'
export const BACKEND_RUNTIME_JIRA_IMAGE_METHOD = 'runtime-ipc.jiraImage'

export {
  BACKEND_TERMINAL_INVOKE_CHANNELS,
  BACKEND_TERMINAL_NOTIFY_CHANNELS,
  type BackendTerminalInvokeChannel,
  type BackendTerminalNotifyChannel
} from './backend-terminal-ipc-channels'

export const BACKEND_CORE_IPC_INVOKE_CHANNELS = [
  ...BACKEND_CATALOG_IPC_INVOKE_CHANNELS,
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
  ...BACKEND_INTEGRATION_IPC_INVOKE_CHANNELS,
  ...BACKEND_LOCAL_TOOLS_IPC_INVOKE_CHANNELS,
  ...BACKEND_DESKTOP_STATE_IPC_INVOKE_CHANNELS,
  ...BACKEND_FILESYSTEM_IPC_INVOKE_CHANNELS,
  ...NOTEBOOK_IPC_CHANNELS,
  ...BACKEND_NATIVE_CHAT_IPC_INVOKE_CHANNELS,
  ...BACKEND_ORCA_PROFILES_IPC_INVOKE_CHANNELS,
  ...BACKEND_MOBILE_IPC_INVOKE_CHANNELS,
  ...BACKEND_SKILLS_IPC_INVOKE_CHANNELS,
  ...BACKEND_TERMINAL_SERVICE_IPC_INVOKE_CHANNELS,
  ...BACKEND_WINDOW_GRAPH_IPC_INVOKE_CHANNELS
] as const

export type BackendCoreIpcInvokeChannel = (typeof BACKEND_CORE_IPC_INVOKE_CHANNELS)[number]

/** Control-peer invoke channels accepted by the backend core IPC host (includes main-only channels). */
export const BACKEND_CONTROL_IPC_INVOKE_CHANNELS = [
  ...BACKEND_CORE_IPC_INVOKE_CHANNELS,
  BACKEND_WINDOW_HOST_CORE_CHANNEL,
  BACKEND_DESKTOP_CORE_CHANNEL,
  BACKEND_SHUTDOWN_CHECKPOINT_CHANNEL
] as const

export { BACKEND_RENDERER_NOTIFY_CHANNELS }

export const BACKEND_CORE_IPC_NOTIFY_CHANNELS = BACKEND_RUNTIME_CONTROL_NOTIFY_CHANNELS

export type BackendCoreIpcNotifyChannel = (typeof BACKEND_CORE_IPC_NOTIFY_CHANNELS)[number]

export function isCatalogBroadcast(
  channel: string
): channel is (typeof CATALOG_BROADCASTS)[number] {
  return CATALOG_BROADCASTS.some((name) => name === channel)
}

/** Allow-listed renderer push channels the backend may ask main to deliver via `runtime-ipc.host`. */
export const BACKEND_CORE_IPC_HOST_SEND_CHANNELS = [
  ...CATALOG_BROADCASTS,
  OWNERSHIP_CREATED_ELSEWHERE_CHANNEL,
  'repos:clone-progress',
  'projectGroups:scanNestedProgress',
  'workspaceCleanup:scanProgress',
  'workspaceSpace:progress',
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
  'agentStatus:awakeLease',
  'preflight:wslDistroRunning',
  ...BACKEND_ORCA_PROFILES_HOST_SEND_CHANNELS,
  ...BACKEND_DESKTOP_STATE_HOST_SEND_CHANNELS,
  ...BACKEND_LOCAL_TOOLS_HOST_SEND_CHANNELS,
  ...BACKEND_FILESYSTEM_HOST_SEND_CHANNELS,
  ...BACKEND_NOTEBOOK_HOST_SEND_CHANNELS,
  ...BACKEND_NATIVE_CHAT_HOST_SEND_CHANNELS,
  ...BACKEND_TERMINAL_SERVICE_HOST_SEND_CHANNELS,
  ...BACKEND_WINDOW_RELAY_HOST_SEND_CHANNELS
] as const

export type BackendCoreIpcHostSendChannel = (typeof BACKEND_CORE_IPC_HOST_SEND_CHANNELS)[number]

export {
  BACKEND_DOCUMENT_RPC_LIMITS,
  BACKEND_RUNTIME_RPC_LIMITS
} from './backend-service-constants'

export const BackendRuntimeCallParamsSchema = lazyZodSchema(() =>
  z
    .object({
      method: z.string().min(1).max(256),
      params: z.unknown().optional(),
      connectionId: z.string().min(1).max(256),
      windowKey: z.string().min(1).optional(),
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
      windowKey: z.string().min(1).optional(),
      method: z.string().min(1).max(256),
      params: z.unknown().optional(),
      connectionId: z.string().min(1).max(256)
    })
    .strip()
)
export const BackendRuntimeStreamEventParamsSchema = lazyZodSchema(() =>
  z
    .object({
      connectionId: z.string().min(1).max(256),
      subscriptionId: z.string().min(1).max(256),
      response: RuntimeRpcEnvelopeSchema
    })
    .strip()
)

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

export const BackendRuntimeTerminalNotifyParamsSchema = backendIpcNotifyParamsSchema(
  BACKEND_TERMINAL_NOTIFY_CHANNELS
)
export type BackendRuntimeTerminalNotifyParams = z.infer<
  typeof BackendRuntimeTerminalNotifyParamsSchema
>
export const BackendRuntimeCoreIpcInvokeParamsSchema = backendIpcInvokeParamsSchema(
  BACKEND_CONTROL_IPC_INVOKE_CHANNELS,
  (ch) => !isBackendRuntimeControlInvokeChannel(ch)
)
export type BackendRuntimeCoreIpcInvokeParams = z.infer<
  typeof BackendRuntimeCoreIpcInvokeParamsSchema
>
export type BackendRuntimeCoreIpcNotifyParams = {
  channel: BackendCoreIpcNotifyChannel
  args: unknown[]
  senderId: number
}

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
    z.object({
      op: z.literal('profileRelaunch'),
      senderId: z.number().int().nonnegative(),
      reason: z.enum(['profile-switch', 'profile-transfer']),
      notice: z.enum(['profile-switched', 'project-moved']).optional()
    }),
    z.object({
      op: z.literal('openExternal'),
      url: z.string(),
      consoleOrigin: z.string().optional()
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
    }),
    z.object({
      op: z.literal('settingsSnapshot'),
      settings: z.record(z.string(), z.unknown())
    }),
    z.object({
      op: z.literal('mobile'),
      action: z.discriminatedUnion('kind', [
        z.object({
          kind: z.literal('status'),
          status: z.enum(MOBILE_RELAY_STATUSES),
          cellUrl: z.string().optional(),
          clockOffsetMs: z.number().optional()
        }),
        z.object({
          kind: z.literal('pairing'),
          notification: z.discriminatedUnion('kind', [
            z.object({
              kind: z.literal('cli-offer-created'),
              deviceId: z.string(),
              scope: z.enum(['mobile', 'runtime']),
              createdAt: z.number()
            }),
            z.object({
              kind: z.literal('device-paired'),
              deviceId: z.string(),
              scope: z.enum(['mobile', 'runtime']),
              deviceName: z.string(),
              source: z.enum(['loopback', 'private', 'tailnet', 'public', 'relay']),
              pairedAt: z.number(),
              viaAccount: z.literal(true).optional()
            })
          ])
        }),
        z.object({ kind: z.literal('refused') }),
        z.object({
          kind: z.literal('open'),
          target: z.enum(['background', 'pairing']),
          environmentId: z.string().min(1).max(256).optional()
        })
      ])
    }),
    z.object({ op: z.literal('profileSaveDelay'), delayed: z.boolean() }),
    z.object({
      op: z.literal('window'),
      action: BackendWindowHostActionSchema
    }),
    z.object({ op: z.literal('raiseWindow'), windowKey: z.string().min(1) }),
    z.object({ op: z.literal('shownVisibleWindow') })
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
