import type {
  BrowserCookieImportSummary,
  BrowserSessionProfileSource
} from '../workspaces/browser-workspace-types'
import type { BrowserCookieImportFailure } from './browser-cookie-import-failure-copy'

/** The jar slot a cookie holds, without its value. */
export type BrowserSourceCookieSlot = {
  name: string
  domain: string
  path: string
  partitionKey?: { topLevelSite: string; hasCrossSiteAncestor: boolean }
}

/** One entry of a cookie file, so both ways into a jar pass the same checks. */
export type BrowserSourceCookie = BrowserSourceCookieSlot & {
  value: string
  secure: boolean
  httpOnly: boolean
  sameSite: 'unspecified' | 'no_restriction' | 'lax' | 'strict'
  /** Seconds; absent on a session cookie. */
  expirationDate?: number
  priority?: 'Low' | 'Medium' | 'High'
}

/** What a server read from one of its own browsers, for the jar a paired desktop keeps. */
export type BrowserSourceCookiesResult =
  | {
      ok: true
      cookies: BrowserSourceCookie[]
      /** Live cookies the server couldn't decrypt; the jar keeps what it has at these slots. */
      undecryptable: BrowserSourceCookieSlot[]
      /** Every cookie in scope, those left out too. */
      totalCookies: number
      /** Why some were left out. */
      leftOut: Pick<
        BrowserCookieImportSummary,
        'partitionSkippedCookies' | 'partitionSkipBreakdown' | 'warning'
      >
      source: Pick<BrowserSessionProfileSource, 'browserFamily' | 'profileName'>
    }
  | BrowserCookieImportFailure
