import type {
  BrowserCaptureSelectionScreenshotResult,
  BrowserExtractHoverResult,
  BrowserGrabResult,
  BrowserNavigateGrabResult,
  BrowserSetGrabModeResult
} from '../../browser/element-grab/browser-grab-types'
import type { BrowserPagePromptResult } from '../../browser/prompts/browser-page-prompt'
import type { BrowserFileChooserAnswerResult } from '../../browser/runtime/runtime-browser-screencast-contracts'
import type {
  AgentBrowserConsoleOutput,
  AgentBrowserDragOutput,
  AgentBrowserNetworkOutput
} from '../../browser/automation/agent-browser-output'
import type {
  BrowserExtensionReloadResult,
  BrowserExtensionSummaryListResult
} from '../../browser/extensions/browser-extension-types'
import type {
  BrowserPasswordAgentLoginResult,
  BrowserPasswordAgentLoginsResult
} from '../../browser/passwords/browser-password-agent-login'
import type {
  BrowserIdentityModeSetResult,
  BrowserIdentityModeStatus
} from '../../browser/identity/browser-user-agent-mode'
import type {
  BrowserBackResult,
  BrowserCaptureStartResult,
  BrowserCaptureStopResult,
  BrowserCheckResult,
  BrowserClearResult,
  BrowserClickResult,
  BrowserConsoleResult,
  BrowserCookieDeleteResult,
  BrowserCookieGetResult,
  BrowserCookieSetResult,
  BrowserDetectProfilesResult,
  BrowserDragResult,
  BrowserEvalResult,
  BrowserFillResult,
  BrowserFindInPageResult,
  BrowserFocusResult,
  BrowserGeolocationResult,
  BrowserGotoResult,
  BrowserHoverResult,
  BrowserInterceptDisableResult,
  BrowserInterceptEnableResult,
  BrowserInterceptListResult,
  BrowserKeypressResult,
  BrowserNetworkLogResult,
  BrowserPdfResult,
  BrowserProfileClearDefaultCookiesResult,
  BrowserProfileCreateResult,
  BrowserProfileDeleteResult,
  BrowserProfileImportFromBrowserResult,
  BrowserProfileListResult,
  BrowserProfileSetDefaultResult,
  BrowserReadImageResult,
  BrowserReadPrintPdfResult,
  BrowserReloadResult,
  BrowserScreenshotResult,
  BrowserScrollResult,
  BrowserSelectAllResult,
  BrowserSelectResult,
  BrowserSnapshotResult,
  BrowserTabAnnotationsResult,
  BrowserTabCurrentResult,
  BrowserTabListResult,
  BrowserTabProfileCloneResult,
  BrowserTabProfileShowResult,
  BrowserTabSetProfileResult,
  BrowserTabShowResult,
  BrowserTabSwitchResult,
  BrowserTypeResult,
  BrowserUploadResult,
  BrowserViewportResetResult,
  BrowserViewportResult,
  BrowserWaitResult
} from '../../browser/runtime/runtime-browser-contracts'
import type { BrowserCookieRefreshSource } from '../../browser/cookies/browser-cookie-refresh'
import type { BrowserCookieSourceSitesResult } from '../../browser/cookies/browser-cookie-source-sites'
import type { GoogleCookieClearResult } from '../../browser/cookies/browser-google-cookie-clear'
import type { BrowserPageSiteDisplay } from '../../browser/site-settings/browser-site-display'
import type { BrowserCertificateProceedResult } from '../../browser/workspaces/browser-workspace-types'

// Older hosts answer an `AgentBrowser*Output`: what the browser helper printed, not yet converted.
export type BrowserRpcResults = {
  'browser.back': BrowserBackResult
  'browser.capture.start': BrowserCaptureStartResult
  'browser.capture.stop': BrowserCaptureStopResult
  'browser.certificate.proceed': BrowserCertificateProceedResult
  'browser.check': BrowserCheckResult
  'browser.clear': BrowserClearResult
  'browser.click': BrowserClickResult
  'browser.console': BrowserConsoleResult | AgentBrowserConsoleOutput
  'browser.cookie.delete': BrowserCookieDeleteResult
  'browser.cookie.get': BrowserCookieGetResult
  'browser.cookie.set': BrowserCookieSetResult
  'browser.drag': BrowserDragResult | AgentBrowserDragOutput
  // A headless server answers the evaluated value; the app answers it as text.
  'browser.eval': { result: unknown; resultEncoding?: BrowserEvalResult['resultEncoding'] }
  'browser.extensionList': BrowserExtensionSummaryListResult
  'browser.extensionReload': BrowserExtensionReloadResult
  'browser.fileChooserAnswer': { result: BrowserFileChooserAnswerResult }
  'browser.fill': BrowserFillResult
  'browser.findInPage': BrowserFindInPageResult
  'browser.focus': BrowserFocusResult
  'browser.forward': BrowserBackResult
  'browser.fullScreenshot': BrowserScreenshotResult
  'browser.geolocation': BrowserGeolocationResult
  'browser.goto': BrowserGotoResult
  'browser.grab.await': BrowserGrabResult
  'browser.grab.cancel': { cancelled: boolean }
  'browser.grab.captureSelection': BrowserCaptureSelectionScreenshotResult
  'browser.grab.extractHover': BrowserExtractHoverResult
  'browser.grab.navigate': BrowserNavigateGrabResult
  'browser.grab.pickedPresent': boolean | null
  'browser.grab.setMode': BrowserSetGrabModeResult
  'browser.grab.viewportBridge': { applied: boolean }
  'browser.hover': BrowserHoverResult
  'browser.identity.get': BrowserIdentityModeStatus
  'browser.identity.set': BrowserIdentityModeSetResult
  'browser.intercept.disable': BrowserInterceptDisableResult
  'browser.intercept.enable': BrowserInterceptEnableResult
  'browser.intercept.list': BrowserInterceptListResult
  'browser.keypress': BrowserKeypressResult
  'browser.network': BrowserNetworkLogResult | AgentBrowserNetworkOutput
  'browser.openUrl': { browserPageId: string }
  'browser.pagePromptAnswer': { result: BrowserPagePromptResult }
  'browser.passwordLogin': BrowserPasswordAgentLoginResult
  'browser.passwordLogins': BrowserPasswordAgentLoginsResult
  'browser.pdf': BrowserPdfResult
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
  'browser.profileSetDefault': BrowserProfileSetDefaultResult
  'browser.readImage': BrowserReadImageResult
  'browser.readPrintPdf': BrowserReadPrintPdfResult
  'browser.reload': BrowserReloadResult
  'browser.screencast.reclaimForDesktop': { reclaimed: boolean }
  'browser.screenshot': BrowserScreenshotResult
  'browser.scroll': BrowserScrollResult
  'browser.select': BrowserSelectResult
  'browser.selectAll': BrowserSelectAllResult
  'browser.setSiteColorScheme': BrowserPageSiteDisplay | null
  'browser.setSiteFitWidth': BrowserPageSiteDisplay | null
  'browser.siteDisplay': BrowserPageSiteDisplay | null
  'browser.snapshot': BrowserSnapshotResult
  'browser.tabAnnotations': BrowserTabAnnotationsResult
  'browser.tabClose': { closed: boolean }
  'browser.tabCreate': { browserPageId: string; homePageUsed?: boolean }
  'browser.tabCurrent': BrowserTabCurrentResult
  'browser.tabList': BrowserTabListResult
  'browser.tabProfileClone': BrowserTabProfileCloneResult
  'browser.tabProfileShow': BrowserTabProfileShowResult
  'browser.tabSetProfile': BrowserTabSetProfileResult
  'browser.tabShow': BrowserTabShowResult
  'browser.tabSwitch': BrowserTabSwitchResult
  'browser.type': BrowserTypeResult
  'browser.upload': BrowserUploadResult
  'browser.viewport': BrowserViewportResult | BrowserViewportResetResult
  'browser.wait': BrowserWaitResult
  'browser.zoom': BrowserPageSiteDisplay | null
}
