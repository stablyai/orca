/** Guest → its webview element: the view to draw. Guest → main: whether it is zoomed. Orca → guest: a command. */
export const BROWSER_PINCH_ZOOM_CHANNEL = 'browser:pinchZoom'

/** `hold` returns to 1x and ignores pinches until `release`. */
export type BrowserPinchZoomCommand = 'enable' | 'reset' | 'hold' | 'release'

/** A pinch counts as a whole wheel notch but moves few pixels; a notch of real Ctrl+wheel moves a quarter or more. */
export function isTrackpadPinch(
  event: Pick<WheelEvent, 'ctrlKey' | 'deltaY'> & { wheelDeltaY?: number }
): boolean {
  return event.ctrlKey && Math.abs(event.deltaY) * 4 < Math.abs(event.wheelDeltaY ?? 0)
}
