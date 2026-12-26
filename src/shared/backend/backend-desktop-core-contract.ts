import { z } from 'zod'
import { CLIPBOARD_IMAGE_MAX_SOURCE_BYTES } from '../clipboard/clipboard-image'
import { CLIPBOARD_TEXT_READ_MAX_BYTES } from '../clipboard/clipboard-text'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

/** Main-only control invoke channel for desktop-native callbacks into the backend core. */
export const BACKEND_DESKTOP_CORE_CHANNEL = 'desktop:core' as const

export const MAX_BACKEND_DESKTOP_CORE_ATTACHMENT_BYTES = Math.max(
  CLIPBOARD_IMAGE_MAX_SOURCE_BYTES,
  CLIPBOARD_TEXT_READ_MAX_BYTES
)

const isBoundedAttachmentBytes = (value: unknown): value is Uint8Array =>
  value instanceof Uint8Array && value.byteLength <= MAX_BACKEND_DESKTOP_CORE_ATTACHMENT_BYTES

export const BackendDesktopCoreCallSchema = lazyZodSchema(() =>
  z.discriminatedUnion('call', [
    z.object({
      call: z.literal('authorizeLocalPath'),
      args: z.object({ path: z.string() })
    }),
    z.object({
      call: z.literal('storeLocalChatAttachment'),
      args: z.object({
        name: z.string().min(1).max(512),
        bytes: z.custom<Uint8Array>(isBoundedAttachmentBytes)
      })
    })
  ])
)
export type BackendDesktopCoreCall = z.infer<typeof BackendDesktopCoreCallSchema>

export const BackendDesktopCoreStringResultSchema = lazyZodSchema(() => z.string().min(1))
