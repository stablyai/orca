import { CONNECTOR_SOURCES } from '../connectors/external-conversation-link'
import { z } from 'zod'
import { BackendPluginShortcutsSchema } from './backend-service-contract'
import { CLIPBOARD_IMAGE_MAX_SOURCE_BYTES } from '../clipboard/clipboard-image'
import { APPEARANCE_MENU_KEYS } from '../settings/appearance-menu'
import { CLIPBOARD_TEXT_READ_MAX_BYTES } from '../clipboard/clipboard-text'
import { PATH_EXISTENCE_BATCH_MAX } from '../file-access/path-existence-batch'
import type { PersistedUIState } from '../orca-profiles/persisted-ui-state-types'
import type { SshTarget } from '../remote-runtime/ssh/ssh-types'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

const MAX_BACKEND_DESKTOP_CORE_ATTACHMENT_BYTES = Math.max(
  CLIPBOARD_IMAGE_MAX_SOURCE_BYTES,
  CLIPBOARD_TEXT_READ_MAX_BYTES
)

export const MAIN_OWNED_UI_KEYS = [
  'lastUpdateCheckAt',
  'pendingUpdateNudgeId',
  'dismissedUpdateNudgeId',
  'dismissedUpdateVersion',
  'trayMinimizeNoticeShown',
  'notificationPermissionRequested',
  'windowMaximized',
  'windowFullScreen',
  'windowBounds',
  'dashboardPopoutBounds',
  'petWindowAnchor'
] as const satisfies readonly (keyof PersistedUIState)[]

export type MainOwnedUiKey = (typeof MAIN_OWNED_UI_KEYS)[number]
export type MainOwnedUiUpdates = Partial<Pick<PersistedUIState, MainOwnedUiKey>>

const isBoundedAttachmentBytes = (value: unknown): value is Uint8Array =>
  value instanceof Uint8Array && value.byteLength <= MAX_BACKEND_DESKTOP_CORE_ATTACHMENT_BYTES

export const MainOwnedUiUpdatesSchema = lazyZodSchema(() => {
  const bounds = z
    .object({
      x: z.number().finite(),
      y: z.number().finite(),
      width: z.number().finite(),
      height: z.number().finite()
    })
    .strict()
  const anchor = z.object({ x: z.number().finite(), y: z.number().finite() }).strict()
  return z
    .object({
      lastUpdateCheckAt: z.number().finite().nullable().optional(),
      pendingUpdateNudgeId: z.string().nullable().optional(),
      dismissedUpdateNudgeId: z.string().nullable().optional(),
      dismissedUpdateVersion: z.string().nullable().optional(),
      trayMinimizeNoticeShown: z.boolean().optional(),
      notificationPermissionRequested: z.boolean().optional(),
      windowMaximized: z.boolean().optional(),
      windowFullScreen: z.boolean().optional(),
      windowBounds: bounds.nullable().optional(),
      dashboardPopoutBounds: bounds.nullable().optional(),
      petWindowAnchor: anchor.nullable().optional()
    })
    .strict()
})
const isSshTargetRecord = (value: unknown): value is SshTarget =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  'id' in value &&
  typeof value.id === 'string' &&
  value.id.length > 0

const terminalRestoreSteps = ['prepare', 'beforeReconnect', 'afterReconnect'] as const
export type TerminalRestoreStep = (typeof terminalRestoreSteps)[number]

const conversation = () =>
  z.object({ source: z.enum(CONNECTOR_SOURCES), externalId: z.string().min(1).max(512) })
export const BotLinkResultSchema = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('home'),
      botId: z.string(),
      conversation: conversation().optional()
    }),
    z.object({
      kind: z.literal('bot-item'),
      botId: z.string(),
      botItem: z.number().int().positive()
    }),
    z.object({
      kind: z.literal('chat'),
      workspaceId: z.string(),
      sessionId: z.string(),
      itemId: z.string().optional()
    })
  ])
)

export const BackendDesktopCoreCallSchema = lazyZodSchema(() =>
  z.discriminatedUnion('call', [
    z.object({
      call: z.literal('prestageBunAotRuntime'),
      args: z.object({ version: z.string().min(1) })
    }),
    z.object({
      call: z.literal('trustFloatingDirectory'),
      args: z.object({ path: z.string().min(1) })
    }),
    z.object({
      call: z.literal('toggleAppearance'),
      args: z.object({ key: z.enum(APPEARANCE_MENU_KEYS) })
    }),
    z.object({
      call: z.literal('verifyLocalEditorSave'),
      args: z.object({
        path: z.string().min(1),
        userFile: z.boolean(),
        sha256: z.string().regex(/^[0-9a-f]{64}$/)
      })
    }),
    z.object({
      call: z.literal('setPluginShortcuts'),
      args: BackendPluginShortcutsSchema
    }),
    z.object({
      call: z.literal('authorizeLocalPath'),
      args: z.object({ path: z.string() })
    }),
    z.object({
      call: z.literal('storeLocalChatAttachment'),
      args: z.object({
        name: z.string().min(1),
        bytes: z.custom<Uint8Array>(isBoundedAttachmentBytes)
      })
    }),
    z.object({
      call: z.literal('saveNativeUiState'),
      args: z.object({ updates: MainOwnedUiUpdatesSchema })
    }),
    z.object({
      call: z.literal('prepareRestart'),
      reason: z.literal('windows-administrator').optional()
    }),
    z.object({ call: z.literal('getUpdateBlockers') }),
    z.object({ call: z.literal('settleCloudSessions') }),
    z.object({ call: z.literal('flushDiagnostics'), cutoffMs: z.number().int().nonnegative() }),
    z.object({
      call: z.literal('restoreTerminals'),
      args: z.object({ step: z.enum(terminalRestoreSteps) })
    }),
    z.object({ call: z.literal('recordSystemSessionEnd') }),
    z.object({
      call: z.literal('permitShellNetworkPaths'),
      args: z.object({ paths: z.array(z.string()).max(PATH_EXISTENCE_BATCH_MAX) })
    }),
    z.object({
      call: z.literal('getSshTarget'),
      args: z.object({ connectionId: z.string().min(1) })
    }),
    z.object({
      call: z.literal('approveUncHost'),
      args: z.object({
        host: z.string().min(1),
        persist: z.boolean()
      })
    }),
    z.object({ call: z.literal('listLocalSshTargetIds') }),
    z.object({ call: z.literal('watchSavedBrowserTabs'), watching: z.boolean() }),
    z.object({
      call: z.literal('openBotDeepLink'),
      args: z.object({
        botId: z.string().min(1).max(128),
        conversation: conversation().optional(),
        sessionId: z.string().optional(),
        itemId: z.string().optional(),
        botItem: z.number().int().positive().optional()
      })
    }),
    z.object({ call: z.literal('getBrowserStartupState') }),
    z.object({ call: z.literal('canStopAllSessions') }),
    z.object({ call: z.literal('confirmNoDaemonSessionsRemain') })
  ])
)
export type BackendDesktopCoreCall = z.infer<typeof BackendDesktopCoreCallSchema>

export const UpdateBlockersSchema = lazyZodSchema(() =>
  z.object({
    runningWork: z.boolean(),
    workingAgents: z.boolean(),
    chatMove: z.boolean(),
    wslMove: z.enum(['move', 'undo']).nullable()
  })
)
export type UpdateBlockers = z.infer<typeof UpdateBlockersSchema>

export const AuthorizeLocalPathResultSchema = lazyZodSchema(() => z.string().min(1))
export type AuthorizeLocalPathResult = z.infer<typeof AuthorizeLocalPathResultSchema>

export const StoreLocalChatAttachmentResultSchema = lazyZodSchema(() =>
  z.string().min(1).nullable()
)
export type StoreLocalChatAttachmentResult = z.infer<typeof StoreLocalChatAttachmentResultSchema>

export const PermitShellNetworkPathsResultSchema = lazyZodSchema(() =>
  z.object({
    allowed: z.array(z.boolean())
  })
)
export type PermitShellNetworkPathsResult = z.infer<typeof PermitShellNetworkPathsResultSchema>

export const GetSshTargetResultSchema = lazyZodSchema(() =>
  z.custom<SshTarget>(isSshTargetRecord).nullable()
)
export type GetSshTargetResult = z.infer<typeof GetSshTargetResultSchema>

export const ApproveUncHostResultSchema = lazyZodSchema(() =>
  z.object({
    approved: z.boolean()
  })
)
export type ApproveUncHostResult = z.infer<typeof ApproveUncHostResultSchema>

export const ListLocalSshTargetIdsResultSchema = lazyZodSchema(() => z.array(z.string().min(1)))
export type ListLocalSshTargetIdsResult = z.infer<typeof ListLocalSshTargetIdsResultSchema>

export const BrowserStartupStateResultSchema = lazyZodSchema(() =>
  z.object({
    hasSavedBrowserTabs: z.boolean(),
    restoredLocalTabSessions: z.array(
      z.object({
        sessionPartition: z.string().optional(),
        sessionProfileId: z.string().optional()
      })
    )
  })
)
export type BrowserStartupStateResult = z.infer<typeof BrowserStartupStateResultSchema>
