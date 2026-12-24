import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { redactBrowserMetadata } from '../browser-metadata-redaction'
import { sliceAtCodeUnitLimit } from '../../text/surrogate-safe-text-slice'
import { browserClientHostJsonByteLength } from './browser-client-host-json-byte-length'
import { redactExtensionClientPageMetadata } from './browser-client-page-metadata-protocol'

const Identity = lazyZodSchema(() => z.string().min(1).max(256))
const Generation = lazyZodSchema(() => z.number().int().min(1).max(0xffff_ffff))

export const BROWSER_CLIENT_POPUP_PAGES_HOST_CAPABILITY = 'client-popup-pages-v1' as const
export const BROWSER_CLIENT_POPUP_STATE_METHOD = 'browser.clientHost.popupState' as const
export const MAX_CLIENT_HOSTED_POPUPS_PER_OPENER = 4
export const BROWSER_CLIENT_POPUP_URL_MAX_LENGTH = 8192
export const BROWSER_CLIENT_POPUP_TITLE_MAX_LENGTH = 4096
export const BROWSER_CLIENT_HOST_POPUP_INVENTORY_MAX_POPUPS = 256
export const BROWSER_CLIENT_HOST_POPUP_INVENTORY_MAX_BYTES = 256 * 1024

export function sanitizeBrowserClientPopupMetadata(input: { url: string; title: string }): {
  url: string
  title: string
} {
  const redacted = redactBrowserMetadata(redactExtensionClientPageMetadata(input))
  return {
    url: sliceAtCodeUnitLimit(redacted.url, BROWSER_CLIENT_POPUP_URL_MAX_LENGTH),
    title: sliceAtCodeUnitLimit(redacted.title, BROWSER_CLIENT_POPUP_TITLE_MAX_LENGTH)
  }
}

export const BrowserClientPopupPageId = lazyZodSchema(() =>
  z
    .string()
    .min(7)
    .max(64)
    .regex(/^popup-[1-9]\d*$/)
)

export const BrowserClientPopupStateSnapshot = lazyZodSchema(() =>
  z.object({
    browserPageId: BrowserClientPopupPageId,
    openerBrowserPageId: Identity,
    openerPageHostGeneration: Generation,
    revision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    url: z.string().max(BROWSER_CLIENT_POPUP_URL_MAX_LENGTH),
    title: z.string().max(BROWSER_CLIENT_POPUP_TITLE_MAX_LENGTH),
    loading: z.boolean()
  })
)

export type BrowserClientPopupStateSnapshot = z.infer<typeof BrowserClientPopupStateSnapshot>

export const BrowserClientPopupStateParams = lazyZodSchema(() =>
  BrowserClientPopupStateSnapshot.extend({
    browserHostClientId: Identity,
    browserHostGeneration: Generation,
    state: z.enum(['open', 'closed'])
  })
)

export type BrowserClientPopupStateParams = z.infer<typeof BrowserClientPopupStateParams>

export const BrowserClientPopupStateRejectReason = lazyZodSchema(() =>
  z.enum(['stale', 'absent', 'rejected'])
)

export const BrowserClientPopupStateAck = lazyZodSchema(() =>
  z.object({
    accepted: z.boolean(),
    reason: BrowserClientPopupStateRejectReason.optional(),
    storedRevision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).optional()
  })
)
export type BrowserClientPopupStateAck = z.infer<typeof BrowserClientPopupStateAck>

export const BrowserClientHostedPopupInventoryList = lazyZodSchema(() =>
  z
    .array(BrowserClientPopupStateSnapshot)
    .max(BROWSER_CLIENT_HOST_POPUP_INVENTORY_MAX_POPUPS)
    .superRefine((popups, context) => {
      const popupIds = new Set<string>()
      const countByOpener = new Map<string, number>()
      for (const [index, popup] of popups.entries()) {
        if (popupIds.has(popup.browserPageId)) {
          context.addIssue({
            code: 'custom',
            message: 'Duplicate browser popup inventory identity',
            path: [index, 'browserPageId']
          })
        }
        popupIds.add(popup.browserPageId)
        const nextCount = (countByOpener.get(popup.openerBrowserPageId) ?? 0) + 1
        countByOpener.set(popup.openerBrowserPageId, nextCount)
        if (nextCount > MAX_CLIENT_HOSTED_POPUPS_PER_OPENER) {
          context.addIssue({
            code: 'custom',
            message: 'Browser popup inventory exceeds per-opener popup limit',
            path: [index, 'openerBrowserPageId']
          })
        }
      }
      if (browserClientHostJsonByteLength(popups) > BROWSER_CLIENT_HOST_POPUP_INVENTORY_MAX_BYTES) {
        context.addIssue({
          code: 'custom',
          message: 'Browser popup inventory exceeds its byte budget'
        })
      }
    })
)

export type BrowserClientHostedPopupInventoryList = z.infer<
  typeof BrowserClientHostedPopupInventoryList
>
