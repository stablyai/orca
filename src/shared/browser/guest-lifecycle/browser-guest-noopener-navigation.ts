/** Guest frame → main: an anchor, area, or form is about to open a noopener target. */
export const BROWSER_GUEST_NOOPENER_NAVIGATION_CHANNEL = 'browser:guestNoOpenerNavigation'

export type BrowserGuestNoOpenerNavigation = {
  kind: 'link' | 'form'
  url: string
  suppressReferrer: boolean
}
