import type { BrowserCookieImportFailure } from './browser-cookie-import-failure-copy'

/** One site in a source browser profile, for choosing which sites to import. */
export type BrowserCookieSourceSite = { site: string; cookies: number }

export type BrowserCookieSourceSitesResult =
  | { ok: true; sites: BrowserCookieSourceSite[] }
  | BrowserCookieImportFailure
