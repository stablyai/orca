/** Guest frame → main: a trusted primary click held Shift with Cmd or Ctrl; main validates the platform chord. */
export const BROWSER_GUEST_LINK_CHORD_CLICK_CHANNEL = 'browser:guestLinkChordClick'

export type BrowserGuestLinkChordClick = {
  shiftKey: boolean
  metaKey: boolean
  ctrlKey: boolean
  altKey: boolean
}
