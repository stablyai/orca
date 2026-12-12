// One range for every caller; the page box, webview and compositor are allocated at this size.
export const BROWSER_VIEWPORT_MAX_DIMENSION = 16_384
export const BROWSER_VIEWPORT_MIN_SCALE = 0.1
export const BROWSER_VIEWPORT_MAX_SCALE = 5

export function isBrowserViewportDimension(n: unknown): n is number {
  return (
    typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= BROWSER_VIEWPORT_MAX_DIMENSION
  )
}

export function isBrowserViewportScale(n: unknown): n is number {
  return (
    typeof n === 'number' &&
    Number.isFinite(n) &&
    n >= BROWSER_VIEWPORT_MIN_SCALE &&
    n <= BROWSER_VIEWPORT_MAX_SCALE
  )
}
