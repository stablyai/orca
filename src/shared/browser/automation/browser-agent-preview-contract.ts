// A downscaled still of a page an agent drives, for the floating preview deck.

export const BROWSER_AGENT_PREVIEW_CAPTURE_CHANNEL = 'browser:captureAgentPreview'

/** Widest still main encodes; the deck draws it at most this wide on a 2x display. */
export const BROWSER_AGENT_PREVIEW_MAX_WIDTH = 720

export type BrowserAgentPreviewCaptureArgs = {
  browserPageId: string
  maxWidth: number
}

export type BrowserAgentPreviewFrame = {
  /** JPEG data URL. */
  dataUrl: string
  width: number
  height: number
}
