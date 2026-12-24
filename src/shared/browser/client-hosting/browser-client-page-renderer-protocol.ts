import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

const Identity = lazyZodSchema(() => z.string().min(1).max(256))
const Partition = lazyZodSchema(() => z.string().min(1).max(512))
const Generation = lazyZodSchema(() => z.number().int().min(1).max(0xffff_ffff))
const WebContentsId = lazyZodSchema(() => z.number().int().positive())
const MetadataRevision = lazyZodSchema(() => z.number().int().min(0).max(Number.MAX_SAFE_INTEGER))

export const BROWSER_CLIENT_PAGE_RENDERER_REQUEST_CHANNEL =
  'browser:clientPageRendererRequest' as const
export const BROWSER_CLIENT_PAGE_RENDERER_REPLY_CHANNEL = 'browser:clientPageRendererReply' as const

export const BrowserClientPageRendererIdentity = lazyZodSchema(() =>
  z.object({
    partition: Partition,
    browserPageId: Identity,
    pageHostGeneration: Generation
  })
)
export type BrowserClientPageRendererIdentity = z.infer<typeof BrowserClientPageRendererIdentity>

const RendererRequestBase = lazyZodSchema(() =>
  z.object({
    requestId: Identity,
    page: BrowserClientPageRendererIdentity
  })
)

export const BrowserClientPageRendererRequest = lazyZodSchema(() =>
  z.discriminatedUnion('type', [
    RendererRequestBase.extend({
      type: z.literal('mountPage'),
      metadataRevision: MetadataRevision.optional()
    }),
    RendererRequestBase.extend({
      type: z.literal('retirePage'),
      // Main saw this guest destroyed: free its page, never start a retirement.
      destroyedGuestId: WebContentsId.optional()
    }),
    RendererRequestBase.extend({
      type: z.literal('rekeyPage'),
      nextPage: BrowserClientPageRendererIdentity
    })
  ])
)
export type BrowserClientPageRendererRequest = z.infer<typeof BrowserClientPageRendererRequest>

export const BrowserClientPageRetiredGuest = lazyZodSchema(() =>
  z.discriminatedUnion('status', [
    z.object({ status: z.literal('absent') }),
    z.object({ status: z.literal('retiring'), webContentsId: WebContentsId }),
    z.object({ status: z.literal('unknown') })
  ])
)
export type BrowserClientPageRetiredGuest = z.infer<typeof BrowserClientPageRetiredGuest>

export const BrowserClientPageRendererOutcome = lazyZodSchema(() =>
  z.discriminatedUnion('type', [
    z.object({ type: z.literal('mounted'), webContentsId: WebContentsId }),
    z.object({ type: z.literal('retired'), guest: BrowserClientPageRetiredGuest.optional() }),
    z.object({ type: z.literal('rekeyed') }),
    z.object({ type: z.literal('failed'), errorCode: Identity })
  ])
)
export type BrowserClientPageRendererOutcome = z.infer<typeof BrowserClientPageRendererOutcome>

const RendererReplyBase = lazyZodSchema(() =>
  RendererRequestBase.pick({ requestId: true, page: true })
)

export const BrowserClientPageRendererReply = lazyZodSchema(() =>
  z.discriminatedUnion('type', [
    RendererReplyBase.extend({
      type: z.literal('mounted'),
      webContentsId: WebContentsId
    }),
    RendererReplyBase.extend({
      type: z.literal('retired'),
      guest: BrowserClientPageRetiredGuest.optional()
    }),
    RendererReplyBase.extend({
      type: z.literal('rekeyed'),
      nextPage: BrowserClientPageRendererIdentity
    }),
    RendererReplyBase.extend({
      type: z.literal('failed'),
      operation: z.enum(['mountPage', 'retirePage', 'rekeyPage']),
      errorCode: Identity
    })
  ])
)
export type BrowserClientPageRendererReply = z.infer<typeof BrowserClientPageRendererReply>
