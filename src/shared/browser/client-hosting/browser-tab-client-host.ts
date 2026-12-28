import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

/** Largest valid JS Date timestamp; a desktop-only tab with this `savedAt` stays until closed or unpaired. */
export const DESKTOP_TAB_KEPT_AT = 8_640_000_000_000_000

/** A server browser tab whose page runs on one paired desktop, not on the server. */
export type BrowserTabClientHost = {
  /** The hosting desktop's persisted identity; it survives restart and re-pair. */
  browserHostClientId: string
  /** Its pairing on this server, kept only so unpairing removes the tab. */
  pairedDeviceId?: string
  /** That desktop's own tab, which the server never opened: only that desktop draws it. */
  desktopOnly?: true
  /** `DESKTOP_TAB_KEPT_AT` for kept desktop-only tabs (dropped only on close or unpair), or last write time. */
  savedAt: number
}

export const browserTabClientHostSchema: z.ZodType<BrowserTabClientHost> = lazyZodSchema(() =>
  z.object({
    browserHostClientId: z.string().min(1).max(256),
    pairedDeviceId: z.string().min(1).max(256).optional(),
    desktopOnly: z.literal(true).optional(),
    savedAt: z.number().int().nonnegative()
  })
)
