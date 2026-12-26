import { z } from 'zod'
import { CLIPBOARD_IMAGE_MAX_SOURCE_BYTES } from '../clipboard/clipboard-image'
import { CLIPBOARD_TEXT_READ_MAX_BYTES } from '../clipboard/clipboard-text'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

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
        name: z.string().min(1),
        bytes: z.custom<Uint8Array>(isBoundedAttachmentBytes)
      })
    }),
    z.object({
      call: z.literal('getAllowedRoots'),
      args: z.object({})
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
    })
  ])
)
export type BackendDesktopCoreCall = z.infer<typeof BackendDesktopCoreCallSchema>

export const AuthorizeLocalPathResultSchema = lazyZodSchema(() => z.string().min(1))
export type AuthorizeLocalPathResult = z.infer<typeof AuthorizeLocalPathResultSchema>

export const StoreLocalChatAttachmentResultSchema = lazyZodSchema(() =>
  z.string().min(1).nullable()
)
export type StoreLocalChatAttachmentResult = z.infer<typeof StoreLocalChatAttachmentResultSchema>

export const GetAllowedRootsResultSchema = lazyZodSchema(() =>
  z.object({
    roots: z.array(z.string()),
    allowedUncHosts: z.array(z.string())
  })
)
export type GetAllowedRootsResult = z.infer<typeof GetAllowedRootsResultSchema>

export const GetSshTargetResultSchema = lazyZodSchema(() =>
  z
    .object({
      id: z.string(),
      label: z.string(),
      host: z.string(),
      port: z.number(),
      username: z.string(),
      owner: z.object({ type: z.literal('on-demand-runtime'), runtimeId: z.string() }).optional(),
      configHost: z.string().optional(),
      identityFile: z.string().optional(),
      identityFiles: z.array(z.string()).optional(),
      identityFileNone: z.boolean().optional(),
      identityAgent: z.string().optional(),
      identitiesOnly: z.boolean().optional(),
      gssapiAuthentication: z.boolean().optional(),
      proxyCommand: z.string().optional(),
      jumpHost: z.string().optional(),
      source: z.enum(['ssh-config', 'manual']).optional(),
      systemSshConnectionReuse: z.boolean().optional(),
      systemSshProxyConnectionReuse: z.boolean().optional(),
      generation: z.number().optional(),
      orcadFence: z
        .object({
          environmentId: z.string(),
          sourceChangedAt: z.string().optional()
        })
        .optional()
    })
    .nullable()
)
export type GetSshTargetResult = z.infer<typeof GetSshTargetResultSchema>

export const ApproveUncHostResultSchema = lazyZodSchema(() =>
  z.object({
    approved: z.boolean()
  })
)
export type ApproveUncHostResult = z.infer<typeof ApproveUncHostResultSchema>
