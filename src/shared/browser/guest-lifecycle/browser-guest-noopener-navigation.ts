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

function parseNoOpenerNavigation(payload: unknown): BrowserGuestNoOpenerNavigation | null {
  const [kind, url, target, suppressReferrer] =
    typeof payload === 'object' && payload !== null
      ? ['kind', 'url', 'target', 'suppressReferrer'].map(
          (k) => Object.getOwnPropertyDescriptor(payload, k)?.value
        )
      : []
  return (kind === 'link' || kind === 'form') &&
    typeof url === 'string' &&
    typeof target === 'string' &&
    target.trim() &&
    typeof suppressReferrer === 'boolean'
    ? { kind, url, target: target.trim(), suppressReferrer }
    : null
}

function matchesNoOpenerNavigation(
  { kind, url, target }: BrowserGuestNoOpenerNavigation,
  { url: reqUrl, frameName = '', features, postBody }: BrowserGuestNoOpenerNavigationRequest
): boolean {
  const blank = target.toLowerCase() === '_blank'
  const targetOk = blank ? !frameName || frameName.toLowerCase() === '_blank' : frameName === target
  if (postBody || features?.trim() || !targetOk) {
    return false
  }
  if (kind === 'link' || url === reqUrl) {
    return url === reqUrl
  }
  try {
    const [a, b] = [new URL(url), new URL(reqUrl)]
    return a.origin === b.origin && a.pathname === b.pathname
  } catch {
    return false
  }
}

export type NoOpenerNavigationTracker = {
  record: (payload: unknown) => void
  consume: (request: BrowserGuestNoOpenerNavigationRequest) => { suppressReferrer: boolean } | null
}

export function createNoOpenerNavigationTracker(
  now: () => number,
  isRecent: (observedAt: number, now: number) => boolean
): NoOpenerNavigationTracker {
  let pending: { at: number; report: BrowserGuestNoOpenerNavigation } | null = null
  return {
    record: (payload) => {
      const parsed = payload === null ? null : parseNoOpenerNavigation(payload)
      if (payload === null || parsed) {
        pending = parsed ? { at: now(), report: parsed } : null
      }
    },
    consume: (request) => {
      const cur = pending
      pending = null
      return cur && isRecent(cur.at, now()) && matchesNoOpenerNavigation(cur.report, request)
        ? { suppressReferrer: cur.report.suppressReferrer }
        : null
    }
  }
}
