/** Guest frame → main: an anchor, area, or form is about to open a noopener target. */
export const BROWSER_GUEST_NOOPENER_NAVIGATION_CHANNEL = 'browser:guestNoOpenerNavigation'

export type BrowserGuestNoOpenerNavigation = {
  kind: 'link' | 'form'
  url: string
  target: string
  suppressReferrer: boolean
}

export type BrowserGuestNoOpenerNavigationRequest = {
  url: string
  frameName?: string
  features?: string
  postBody?: unknown
}

export function parseBrowserGuestNoOpenerNavigation(
  payload: unknown
): BrowserGuestNoOpenerNavigation | null {
  if (typeof payload !== 'object' || payload === null) {
    return null
  }
  const [kind, url, target, suppressReferrer] = ['kind', 'url', 'target', 'suppressReferrer'].map(
    (key) => Object.getOwnPropertyDescriptor(payload, key)?.value
  )
  if (
    (kind !== 'link' && kind !== 'form') ||
    typeof url !== 'string' ||
    typeof target !== 'string' ||
    !target.trim() ||
    typeof suppressReferrer !== 'boolean'
  ) {
    return null
  }
  return { kind, url, target: target.trim(), suppressReferrer }
}

export function matchesNoOpenerNavigationRequest(
  report: BrowserGuestNoOpenerNavigation,
  request: BrowserGuestNoOpenerNavigationRequest
): boolean {
  const frameName = request.frameName ?? ''
  const targetMatches =
    report.target.toLowerCase() === '_blank'
      ? frameName === '' || frameName.toLowerCase() === '_blank'
      : frameName === report.target
  if (request.postBody || request.features?.trim() || !targetMatches) {
    return false
  }
  if (report.kind === 'link' || report.url === request.url) {
    return report.url === request.url
  }
  try {
    const a = new URL(report.url)
    const b = new URL(request.url)
    return a.origin === b.origin && a.pathname === b.pathname
  } catch {
    return false
  }
}
