import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export type BrowserCookieRefreshSource = {
  recordRevision: string
  browserFamily: string
  profileDirectory: string
  profileName: string
  siteCount: number
  allSites: boolean
  lastImportAt: number
  lastRefreshedAt: number | null
}

export type BrowserCookieRefreshTarget = {
  profileId: string
  browserPageId?: string
  profile?: unknown
} & (
  | { environmentId: string; pairingRevision: number | null; sshTargetId?: never }
  | { environmentId?: never; pairingRevision?: never; sshTargetId?: string }
)

export const BrowserCookieRefreshOptions = lazyZodSchema(() =>
  z.object({
    recordRevision: z.string().min(1),
    // A follow-up refresh can replace only the sites the previous refresh kept.
    changedSites: z.array(z.string().min(1).max(253)).min(1).optional()
  })
)
export type BrowserCookieRefreshOptions = z.infer<typeof BrowserCookieRefreshOptions>
