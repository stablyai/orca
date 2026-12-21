/** Guest → its webview element: the view to draw. Guest → main: whether it is zoomed. Orca → guest: a command. */
export const BROWSER_PINCH_ZOOM_CHANNEL = 'browser:pinchZoom'

/** `hold` returns to 1x and ignores pinches until `release`. */
export type BrowserPinchZoomCommand = 'enable' | 'reset' | 'hold' | 'release'
