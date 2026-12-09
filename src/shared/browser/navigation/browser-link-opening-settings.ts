import type { InstalledBrowser } from '../installed-browsers/installed-browser'

export type BrowserLinkOpeningSettings = {
  /** Links from Orca surfaces join the browser without taking focus from the pane they came from. */
  openLinksInAppInBackground?: boolean
  /** An installed browser offered as one more link action beside the system browser; null hides the action. */
  extraLinkBrowser?: InstalledBrowser | null
}
