import type { GrabIntent } from './browser-grab-types'

/** The tool a left click on the browser toolbar's Annotate button starts. */
export type BrowserAnnotateButtonTool = 'grab' | 'annotate'

export const DEFAULT_BROWSER_ANNOTATE_BUTTON_TOOL: BrowserAnnotateButtonTool = 'grab'

export type BrowserAnnotateButtonGlobalSettings = {
  /** Settings > Browser; missing or unknown values keep the original Grab-first click. */
  browserAnnotateButtonTool?: BrowserAnnotateButtonTool
}

export function isBrowserAnnotateButtonTool(value: unknown): value is BrowserAnnotateButtonTool {
  return value === 'grab' || value === 'annotate'
}

/** Picker intent for a click on the idle button. Anything but 'annotate' means Grab. */
export function getBrowserAnnotateButtonIntent(tool: unknown): GrabIntent {
  return tool === 'annotate' ? 'annotate' : 'copy'
}
