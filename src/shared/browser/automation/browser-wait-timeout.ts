/** How long `orca browser wait` waits for a condition when no --timeout is given. */
export const BROWSER_WAIT_DEFAULT_TIMEOUT_MS = 25_000

/** How much longer than the wait itself a forwarding hop waits for the reply. */
export const BROWSER_WAIT_REQUEST_MARGIN_MS = 30_000

/** Deadline for a hop that forwards `browser.wait`; it outlives the wait so the host reports the timeout. */
export function browserWaitRequestTimeoutMs(timeout: unknown): number {
  return Math.max(
    60_000,
    (typeof timeout === 'number' ? timeout : 0) + BROWSER_WAIT_REQUEST_MARGIN_MS
  )
}

/** A wait with no condition is a fixed pause that always lasts its whole --timeout. */
export function isBrowserWaitPause(params: {
  selector?: unknown
  text?: unknown
  url?: unknown
  load?: unknown
  fn?: unknown
}): boolean {
  return !params.selector && !params.text && !params.url && !params.load && !params.fn
}
