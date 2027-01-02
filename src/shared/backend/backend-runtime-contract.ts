import { KnownRuntimeEnvironmentSchema } from '../remote-runtime/host-catalog/runtime-environment-schemas'
import { savedBrowserTabsSchema } from './backend-saved-browser-tabs'
import { BACKEND_TELEMETRY_MAIN_TRACK_CHANNEL } from './backend-telemetry-ipc-channels'
import {
  DesktopNoticeSchema,
  NOTIFICATION_FACTS,
  NotificationEventSchema
} from './backend-notifications'
import { CATALOG_BROADCASTS } from './backend-worktree-ipc-channels'
import { MOBILE_RELAY_STATUSES } from '../remote-runtime/relay/mobile-relay-status'
import { z } from 'zod'
import { RELEASE_CHANNELS } from '../updater/release-channel'
import { backendTeamRulesSchema } from './backend-team-rules-contract'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { RuntimeRpcEnvelopeSchema } from '../remote-runtime/rpc/runtime-rpc-envelope'
import {
  BACKEND_TERMINAL_INVOKE_CHANNELS,
  BACKEND_TERMINAL_NOTIFY_CHANNELS
} from './backend-terminal-ipc-channels'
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
import {
  BACKEND_CORE_IPC_HOST_SEND_CHANNELS,
  BACKEND_CORE_IPC_INVOKE_CHANNELS
} from './backend-runtime-ipc-channels'

export {
  BACKEND_RUNTIME_UNAVAILABLE_CODE,
  backendRuntimeUnavailableResponse,
  BACKEND_RUNTIME_CALL_METHOD,
  BACKEND_RUNTIME_SUBSCRIBE_METHOD,
  BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD
} from './backend-document-ipc'

export const BACKEND_RUNTIME_STREAM_EVENT_METHOD = 'runtime-stream.event'
export const BACKEND_RUNTIME_CLEANUP_CONNECTION_METHOD = 'runtime-cleanup.connection'
export const BACKEND_RUNTIME_TERMINAL_INVOKE_METHOD = 'runtime-terminal.invoke'
export const BACKEND_RUNTIME_TERMINAL_NOTIFY_METHOD = 'runtime-terminal.notify'
export const BACKEND_BROWSER_STREAM = 'runtime-browser-stream.start'
export const BACKEND_BROWSER_GRAB = 'runtime-browser-grab.call'
export const BACKEND_BROWSER_VIEWER = 'runtime-browser-viewer.message'
export const BACKEND_BROWSER_HOST = 'runtime-browser.host'
export const BACKEND_BROWSER_COMMAND = 'runtime-browser.command'
export const BACKEND_BROWSER_ANSWER = 'runtime-browser-answer.command'
export const BACKEND_RUNTIME_CORE_IPC_HOST_METHOD = 'runtime-ipc.host'
export const BACKEND_HEAVY_WORKER_METHOD = 'runtime-worker.control'
export const BackendHeavyWorkerRequestSchema = lazyZodSchema(() =>
  z.discriminatedUnion('op', [
    z.object({ op: z.literal('retry') }),
    z.object({ op: z.literal('status') }),
    z.object({
      op: z.literal('spawn'),
      id: z.number().int().positive(),
      name: z.enum(['orca-claude-rewind-transcript', 'orca-workspace-space-scan']),
      workerData: z.unknown().optional()
    }),
    z.object({
      op: z.literal('terminating'),
      id: z.number().int().positive(),
      unanswered: z.boolean()
    }),
    z.object({
      op: z.literal('ended'),
      id: z.number().int().positive(),
      reason: z.enum([
        'exit',
        'lost',
        'oom',
        'start-failed',
        'ERR_WORKER_INIT_FAILED',
        'ERR_WORKER_OUT_OF_MEMORY'
      ])
    })
  ])
)

export type BackendHeavyWorkerEndReason = Extract<
  z.infer<typeof BackendHeavyWorkerRequestSchema>,
  { op: 'ended' }
>['reason']

export const BACKEND_RUNTIME_JIRA_IMAGE_METHOD = 'runtime-ipc.jiraImage'

export {
  BACKEND_TERMINAL_INVOKE_CHANNELS,
  BACKEND_TERMINAL_NOTIFY_CHANNELS,
  type BackendTerminalInvokeChannel,
  type BackendTerminalNotifyChannel
} from './backend-terminal-ipc-channels'

export {
  BACKEND_CORE_IPC_HOST_SEND_CHANNELS,
  BACKEND_CORE_IPC_INVOKE_CHANNELS,
  type BackendCoreIpcHostSendChannel,
  type BackendCoreIpcInvokeChannel
} from './backend-runtime-ipc-channels'

/** Control-peer invoke channels accepted by the backend core IPC host (includes main-only channels). */
export const BACKEND_CONTROL_IPC_INVOKE_CHANNELS = [
  ...BACKEND_CORE_IPC_INVOKE_CHANNELS,
  NOTIFICATION_FACTS,
  BACKEND_WINDOW_HOST_CORE_CHANNEL,
  BACKEND_DESKTOP_CORE_CHANNEL,
  BACKEND_SHUTDOWN_CHECKPOINT_CHANNEL,
  BACKEND_TELEMETRY_MAIN_TRACK_CHANNEL
] as const

export { BACKEND_RENDERER_NOTIFY_CHANNELS }

export const BACKEND_CORE_IPC_NOTIFY_CHANNELS = BACKEND_RUNTIME_CONTROL_NOTIFY_CHANNELS

export type BackendCoreIpcNotifyChannel = (typeof BACKEND_CORE_IPC_NOTIFY_CHANNELS)[number]

export function isCatalogBroadcast(
  channel: string
): channel is (typeof CATALOG_BROADCASTS)[number] {
  return CATALOG_BROADCASTS.some((name) => name === channel)
}

export {
  BACKEND_BROWSER_ROWS,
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

export const DesktopMetricsSchema = lazyZodSchema(() =>
  z.object({
    mainPid: z.number().int().positive(),
    browserPids: z.array(z.number().int().positive()),
    metrics: z
      .array(
        z.object({
          pid: z.number().int().positive(),
          type: z.string(),
          cpu: z.object({ percentCPUUsage: z.number() })
        })
      )
      .nonempty()
  })
)

export const BackendRuntimeCoreIpcHostParamsSchema = lazyZodSchema(() =>
  z.discriminatedUnion('op', [
    NotificationEventSchema,
    DesktopNoticeSchema,
    z.object({
      op: z.literal('removeNotices'),
      paneKey: z.string(),
      ids: z.array(z.string()).readonly().optional()
    }),
    savedBrowserTabsSchema,
    z.object({ op: z.literal('appMetrics') }),
    z.object({
      op: z.literal('restartToFinishMove'),
      recoveryCreatedAt: z.number().optional(),
      reason: z.enum(['wsl-drive-conversion', 'distro-worktree-move'])
    }),
    z.object({ op: z.literal('desktopAway') }),
    z.object({ op: z.literal('reloadForMove'), senderId: z.number().int().positive() }),
    z.object({ op: z.literal('markMovePagesOutdated') }),
    z.object({ op: z.literal('wslMovePresence') }),
    z.object({
      op: z.literal('uninstall'),
      action: z.discriminatedUnion('kind', [
        z.object({ kind: z.literal('identity') }),
        z.object({ kind: z.literal('getCliStatus') }),
        z.object({ kind: z.literal('removeCli') }),
        z.object({ kind: z.literal('reveal'), path: z.string().min(1) }),
        z.object({ kind: z.literal('openWindowsUninstaller'), path: z.string().min(1).nullable() }),
        z.object({ kind: z.literal('quit') })
      ])
    }),
    z.object({ op: z.literal('plugin'), action: z.unknown() }),
    backendTeamRulesSchema,
    z.object({
      op: z.literal('send'),
      documentId: z.string().optional(),
      senderId: z.number().int().nonnegative().nullable(),
      channel: z.enum(BACKEND_CORE_IPC_HOST_SEND_CHANNELS),
      args: z.array(z.unknown()).max(4)
    }),
    z.object({
      op: z.literal('openSignInPage'),
      url: z.string()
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
    z.object({ op: z.literal('speechMicrophone') }),
    z.object({ op: z.literal('speechLocale') }),
    z.object({
      op: z.literal('deviceClipboard'),
      text: z.string(),
      expectedChangeCount: z.number().int().nonnegative().optional()
    }),
    z.object({ op: z.literal('trash'), path: z.string().min(1) }),
    z.object({
      op: z.literal('jiraGrant'),
      grants: z.array(JiraImageGrantSnapshotSchema).max(2048)
    }),
    z.object({
      op: z.literal('resolveProxy'),
      url: z
        .string()
        .max(8192)
        .url()
        .regex(/^https?:\/\//i)
    }),
    z.object({
      op: z.literal('proxySettings'),
      httpProxyUrl: z.string().max(2048).nullable().optional(),
      httpProxyBypassRules: z.string().max(16_384).nullable().optional()
    }),
    z.object({
      op: z.literal('settingsSnapshot'),
      updateUi: z
        .object({
          releaseChannelOverride: z.enum(RELEASE_CHANNELS).nullish().catch(null),
          lastUpdateCheckAt: z.number().nullable(),
          pendingUpdateNudgeId: z.string().nullish(),
          dismissedUpdateNudgeId: z.string().nullish()
        })
        .optional(),
      settings: z.record(z.string(), z.unknown())
    }),
    z.object({
      op: z.literal('runtimeRpcStartFailure'),
      message: z.string(),
      code: z.string().nullable()
    }),
    z.object({
      op: z.literal('backgroundRunAwake'),
      held: z.boolean(),
      sequence: z.number().int().positive()
    }),
    z.object({ op: z.literal('sshHolds'), value: z.unknown() }),
    z.object({ op: z.literal('dashboardPreview'), ptyId: z.string().min(1) }),
    z.object({ op: z.literal('isOwnAppProcess'), pid: z.number().int().positive() }),
    z.object({ op: z.literal('clearServerStorage'), environmentId: z.string().min(1) }),
    z.object({ op: z.literal('clearSshBrowserStorage'), targetId: z.string().min(1) }),
    z.object({
      op: z.literal('bunAotRuntime'),
      path: z.string().nullable(),
      held: z.boolean(),
      proven: z.boolean().optional()
    }),
    z.object({
      op: z.literal('mobile'),
      action: z.discriminatedUnion('kind', [
        z.object({
          kind: z.literal('status'),
          status: z.enum(MOBILE_RELAY_STATUSES),
          cellUrl: z.string().optional(),
          clockOffsetMs: z.number().optional(),
          reason: z.string().optional()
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
      op: z.literal('profileSaveFailure'),
      message: z.string(),
      outcome: z.enum(['known-failure', 'indeterminate'])
    }),
    z.object({
      op: z.literal('window'),
      action: BackendWindowHostActionSchema
    }),
    z.object({ op: z.literal('raiseWindow'), windowKey: z.string().min(1) }),
    z.object({
      op: z.literal('wslMoveBrowser'),
      action: z.discriminatedUnion('kind', [
        z.object({ kind: z.literal('sessionsReady') }),
        z.object({ kind: z.literal('orcaProfileId') }),
        z.object({ kind: z.literal('listBrowserProfiles') }),
        z.object({
          kind: z.literal('resolveHostStorage'),
          args: z.tuple([z.string(), KnownRuntimeEnvironmentSchema])
        }),
        z.object({
          kind: z.literal('bindHostPartition'),
          args: z.tuple([
            z.object({
              orcaProfileId: z.string(),
              storageScope: z.string(),
              authorityConnectionIdentity: z.string(),
              pairingAuthorityConnectionIdentity: z.string()
            }),
            z.string()
          ])
        }),
        z.object({ kind: z.literal('copyCookies'), args: z.tuple([z.string(), z.string()]) }),
        z.object({ kind: z.literal('flushCookies'), args: z.tuple([z.string()]) })
      ])
    }),
    z.object({ op: z.literal('shownVisibleWindow') }),
    z.object({ op: z.literal('confirmElevatedRestart') }),
    z.object({
      op: z.literal('openAccountSignInLink'),
      provider: z.enum(['claude', 'codex']),
      signInLink: z.string().min(1).max(16_384)
    }),
    z.object({
      op: z.literal('wslDistroMayHaveStopped'),
      distro: z.string().min(1).max(256),
      shellExit: z.boolean().optional(),
      seen: z.boolean().optional(),
      disappeared: z.boolean().optional(),
      observedMonotonicMs: z.number().finite().nonnegative().optional()
    }),
    z.object({
      op: z.literal('resetMacFolderAccess'),
      cwdClass: z.enum(['documents', 'desktop', 'downloads']),
      canonicalPath: z.string().min(1)
    })
  ])
)
export type BackendRuntimeCoreIpcHostParams = z.infer<typeof BackendRuntimeCoreIpcHostParamsSchema>

export type BackendWslMoveBrowserAction = Extract<
  BackendRuntimeCoreIpcHostParams,
  { op: 'wslMoveBrowser' }
>['action']
