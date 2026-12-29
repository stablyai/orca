import type { BrowserTabClientHost } from './browser-tab-client-host'

export type BrowserTabVisibility = {
  ownHostClientId: string | null
  hides: 'desktopOnly' | 'everyHosted'
}

export function isHiddenHostedBrowserTab(
  host: BrowserTabClientHost | undefined,
  view: BrowserTabVisibility
): boolean {
  return Boolean(
    host &&
    (host.desktopOnly || view.hides === 'everyHosted') &&
    host.browserHostClientId !== view.ownHostClientId
  )
}
