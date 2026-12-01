import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { MAX_REMOTE_TAB_FAVICON_URL_LENGTH } from '../browser-favicon-url'

const Identity = lazyZodSchema(() => z.string().min(1).max(256))
const Generation = lazyZodSchema(() => z.number().int().min(1).max(0xffff_ffff))

export const BROWSER_CLIENT_PAGE_METADATA_METHOD = 'browser.clientHost.pageMetadata' as const

export const BrowserClientPageMetadataParams = lazyZodSchema(() =>
  z.object({
    browserHostClientId: Identity,
    browserHostGeneration: Generation,
    browserPageId: Identity,
    pageHostGeneration: Generation,
    revision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    url: z.string().max(8192),
    title: z.string().max(4096),
    loading: z.boolean(),
    canGoBack: z.boolean(),
    canGoForward: z.boolean(),
    /** From `remoteTabFaviconUrl`; older desktops omit it. */
    faviconUrl: z.string().max(MAX_REMOTE_TAB_FAVICON_URL_LENGTH).nullable().optional()
  })
)

export type BrowserClientPageMetadataParams = z.infer<typeof BrowserClientPageMetadataParams>

export const BrowserClientPageMetadataAck = lazyZodSchema(() => z.object({ accepted: z.boolean() }))
export type BrowserClientPageMetadataAck = z.infer<typeof BrowserClientPageMetadataAck>

/** accepted:false means the runtime already has a newer revision, not failure; report it so the renderer can distinguish acknowledged URL state from the creation URL. */
export type BrowserClientPageMetadataPublishOutcome =
  | { status: 'published'; accepted: boolean }
  /** Main declined to forward it at all: untrusted sender or malformed params. */
  | { status: 'refused' }
  | { status: 'failed'; errorCode: string }

const CHROME_EXTENSION_SCHEME_PREFIX = /^chrome-extension:/i

export function isChromeExtensionSchemeUrl(url: string | null | undefined): boolean {
  return typeof url === 'string' && CHROME_EXTENSION_SCHEME_PREFIX.test(url.trim())
}

/** Paired servers and mobile never receive or drive desktop-local chrome-extension:// pages. */
export function redactExtensionClientPageMetadata<
  T extends { url: string; title: string; faviconUrl?: string | null }
>(metadata: T): T {
  if (!isChromeExtensionSchemeUrl(metadata.url)) {
    return metadata
  }
  return {
    ...metadata,
    url: 'about:blank',
    title: '',
    ...('faviconUrl' in metadata ? { faviconUrl: null } : {})
  }
}
