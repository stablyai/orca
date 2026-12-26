import { z } from 'zod'
import { CLIPBOARD_IMAGE_MAX_SOURCE_BYTES } from '../clipboard/clipboard-image'
import { CLIPBOARD_TEXT_READ_MAX_BYTES } from '../clipboard/clipboard-text'
import type { PersistedUIState } from '../orca-profiles/persisted-ui-state-types'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const MAX_BACKEND_DESKTOP_CORE_ATTACHMENT_BYTES = Math.max(
  CLIPBOARD_IMAGE_MAX_SOURCE_BYTES,
  CLIPBOARD_TEXT_READ_MAX_BYTES
)

export const MAIN_OWNED_UI_KEYS = [
  'lastUpdateCheckAt',
  'pendingUpdateNudgeId',
  'dismissedUpdateNudgeId',
  'dismissedUpdateVersion',
  'trayMinimizeNoticeShown',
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
      windowMaximized: z.boolean().optional(),
      windowFullScreen: z.boolean().optional(),
      windowBounds: bounds.nullable().optional(),
      dashboardPopoutBounds: bounds.nullable().optional(),
      petWindowAnchor: anchor.nullable().optional()
    })
    .strict()
})

export const BackendDesktopCoreCallSchema = lazyZodSchema(() =>
  z.discriminatedUnion('call', [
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
      args: z.object({ seq: z.number().int().positive(), updates: MainOwnedUiUpdatesSchema })
    }),
    z.object({ call: z.literal('readNativeUiState') }),
    z.object({ call: z.literal('prepareRestart') })
  ])
)
export type BackendDesktopCoreCall = z.infer<typeof BackendDesktopCoreCallSchema>

export const AuthorizeLocalPathResultSchema = lazyZodSchema(() => z.string().min(1))
export type AuthorizeLocalPathResult = z.infer<typeof AuthorizeLocalPathResultSchema>

export const StoreLocalChatAttachmentResultSchema = lazyZodSchema(() =>
  z.string().min(1).nullable()
)
export type StoreLocalChatAttachmentResult = z.infer<typeof StoreLocalChatAttachmentResultSchema>
export const SaveNativeUiStateResultSchema = lazyZodSchema(() =>
  z.object({ seq: z.number().int().positive() })
)
export type SaveNativeUiStateResult = z.infer<typeof SaveNativeUiStateResultSchema>
export const PrepareRestartResultSchema = lazyZodSchema(() => z.object({ ok: z.literal(true) }))
export type PrepareRestartResult = z.infer<typeof PrepareRestartResultSchema>
