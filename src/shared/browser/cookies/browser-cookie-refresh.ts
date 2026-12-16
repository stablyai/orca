export type BrowserCookieRefreshSource = {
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
