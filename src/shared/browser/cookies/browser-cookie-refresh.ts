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
  sshTargetId?: string
  environmentId?: string
  browserPageId?: string
  profile?: unknown
}
