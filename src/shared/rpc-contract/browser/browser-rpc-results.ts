import type { BrowserCookieRefreshSource } from '../../browser/cookies/browser-cookie-refresh'
import type { BrowserCookieSourceSitesResult } from '../../browser/cookies/browser-cookie-source-sites'
import type { GoogleCookieClearResult } from '../../browser/cookies/browser-google-cookie-clear'
import type {
  BrowserBackResult,
  BrowserDetectProfilesResult,
  BrowserGotoResult,
  BrowserProfileClearDefaultCookiesResult,
  BrowserProfileCreateResult,
  BrowserProfileDeleteResult,
  BrowserProfileImportFromBrowserResult,
  BrowserProfileListResult,
  BrowserReadImageResult,
  BrowserReadPrintPdfResult,
  BrowserReloadResult,
  BrowserTabSetProfileResult
} from '../../browser/runtime/runtime-browser-contracts'
import type { BrowserPageSiteDisplay } from '../../browser/site-settings/browser-site-display'
import type { BrowserCertificateProceedResult } from '../../browser/workspaces/browser-workspace-types'

export type BrowserRpcResults = {
  'browser.back': BrowserBackResult
  'browser.certificate.proceed': BrowserCertificateProceedResult
  'browser.forward': BrowserBackResult
  'browser.goto': BrowserGotoResult
  'browser.profileClearCookies': BrowserProfileClearDefaultCookiesResult
  'browser.profileClearDefaultCookies': BrowserProfileClearDefaultCookiesResult
  'browser.profileClearGoogleCookies': GoogleCookieClearResult
  'browser.profileCookieRefreshSource': { source: BrowserCookieRefreshSource | null }
  'browser.profileCreate': BrowserProfileCreateResult
  'browser.profileDelete': BrowserProfileDeleteResult
  'browser.profileDetectBrowsers': BrowserDetectProfilesResult
  'browser.profileImportFromBrowser': BrowserProfileImportFromBrowserResult
  'browser.profileImportSitesFromBrowser': BrowserProfileImportFromBrowserResult
  'browser.profileList': BrowserProfileListResult
  'browser.profileListSourceSites': BrowserCookieSourceSitesResult
  'browser.profileRefreshCookies': BrowserProfileImportFromBrowserResult
  'browser.readImage': BrowserReadImageResult
  'browser.readPrintPdf': BrowserReadPrintPdfResult
  'browser.reload': BrowserReloadResult
  'browser.screencast.reclaimForDesktop': { reclaimed: boolean }
  'browser.setSiteColorScheme': BrowserPageSiteDisplay | null
  'browser.setSiteFitWidth': BrowserPageSiteDisplay | null
  'browser.siteDisplay': BrowserPageSiteDisplay | null
  'browser.tabCreate': { browserPageId: string; homePageUsed?: boolean }
  'browser.tabSetProfile': BrowserTabSetProfileResult
  'browser.zoom': BrowserPageSiteDisplay | null
}
