export const BROWSER_SCREENCAST_HD_INTERVAL_MS = 33
export const BROWSER_SCREENCAST_HD_QUALITY = 84
export const BROWSER_SCREENCAST_STILL_QUALITY = 92
export const BROWSER_SCREENCAST_HD_MAX_WIDTH = 2560
export const BROWSER_SCREENCAST_HD_MAX_HEIGHT = 3072
export const BROWSER_SCREENCAST_HD_MAX_PIXELS = 4 * 1024 * 1024

export function fitHdScreencastDimensions(width: number, height: number) {
  const scale = Math.min(
    1,
    BROWSER_SCREENCAST_HD_MAX_WIDTH / width,
    BROWSER_SCREENCAST_HD_MAX_HEIGHT / height,
    Math.sqrt(BROWSER_SCREENCAST_HD_MAX_PIXELS / (width * height))
  )
  return { maxWidth: Math.floor(width * scale), maxHeight: Math.floor(height * scale) }
}
