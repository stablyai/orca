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
    (k) => Object.getOwnPropertyDescriptor(payload, k)?.value
  )
  return (kind === 'link' || kind === 'form') &&
    typeof url === 'string' &&
    typeof target === 'string' &&
    target.trim() &&
    typeof suppressReferrer === 'boolean'
    ? { kind, url, target: target.trim(), suppressReferrer }
    : null
}

export function matchesNoOpenerNavigationRequest(
  report: BrowserGuestNoOpenerNavigation,
  request: BrowserGuestNoOpenerNavigationRequest
): boolean {
  const frame = request.frameName ?? ''
  const targetOk =
    report.target.toLowerCase() === '_blank'
      ? frame === '' || frame.toLowerCase() === '_blank'
      : frame === report.target
  if (request.postBody || request.features?.trim() || !targetOk) {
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
