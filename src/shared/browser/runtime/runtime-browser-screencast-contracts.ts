import type { BrowserAgentPointerPoint } from '../automation/browser-agent-activity-contract'
import type {
  BrowserContextMenuTarget,
  BrowserDownloadFinishedEvent,
  BrowserDownloadRequestedEvent
} from '../guest-lifecycle/browser-guest-events'
import type {
  BrowserPagePromptRequest,
  BrowserStreamedPagePromptKind
} from '../prompts/browser-page-prompt'
import type { BrowserScreencastViewportUpdate } from '../screencast/browser-screencast-protocol'
import type { RuntimeTerminalDriverState } from '../../remote-runtime/session-graph/runtime-session-contracts'

/** What a local guest shows under the mouse: its cursor (an Electron cursor type) and hovered link. */
export type BrowserScreencastPointer = { cursor: string; targetUrl: string }
export type BrowserScreencastPointerResult = { type: 'pointer' } & BrowserScreencastPointer

/** A menu an injected right press opened; sent only to viewers that asked with `contextMenus: 1`. */
export type BrowserScreencastContextMenuResult = { type: 'contextMenu' } & BrowserContextMenuTarget

export type BrowserScreencastEndResult = { type: 'end'; subscriptionId: string }
export type BrowserScreencastDialogResult = {
  type: 'dialog'
  dialogType: string
  message: string
  /** Older hosts omit these two; viewers then start a prompt empty and name no origin. */
  defaultPromptText?: string
  origin?: string | null
}
export type BrowserScreencastDialogClosedResult = { type: 'dialogClosed' }
/** Sent only to viewers that asked with `pagePrompts: 1`; answered with browser.pagePromptAnswer. */
export type BrowserScreencastPagePromptResult = {
  type: 'pagePrompt'
  request: BrowserPagePromptRequest<BrowserStreamedPagePromptKind>
}
/** Answered (here or by another viewer), timed out, or the page navigated away. */
export type BrowserScreencastPagePromptClosedResult = {
  type: 'pagePromptClosed'
  requestId: string
}
/** The viewer's own input opened the page's file picker; answered with browser.fileChooserAnswer. */
export type BrowserFileChooserRequest = {
  requestId: string
  multiple: boolean
  /** True for `<input type="file" webkitdirectory>`; omitted on ordinary file choosers and older hosts. */
  directory?: boolean
}
/** `failed`: the page's input was gone by the time the files arrived. */
export type BrowserFileChooserAnswerResult = 'answered' | 'rejected' | 'failed'
export type BrowserScreencastFileChooserResult = {
  type: 'fileChooser'
  request: BrowserFileChooserRequest
}
/** Sent only to viewers that asked with `agentCursor: 1`: where an agent's command moves or presses, in the page's CSS px. */
export type BrowserScreencastAgentCursorResult = {
  type: 'agentCursor'
} & BrowserAgentPointerPoint
/** Sent only to viewers that asked with `driverEvents: 1`, after `ready` and on each change; a phone driving it locks other viewers' input. */
export type BrowserScreencastDriverResult = {
  type: 'driver'
  browserPageId: string
  driver: RuntimeTerminalDriverState
}
/** Sent only to viewers that asked with `downloads: 1`: a page's download starting and ending, as a local window hears them. */
export type BrowserScreencastDownloadResult =
  | { type: 'downloadRequested'; download: BrowserDownloadRequestedEvent }
  | {
      type: 'downloadFinished'
      download: BrowserDownloadFinishedEvent
      // Only for a viewer that asked with `downloadCopyStreams: 1`: browser.downloadCopyStream sends the saved file once.
      copyId?: string
    }
/** Sent only to a viewer that asked with `prints: 1`, when its own input made the page call print(); it reads the PDF printed then with browser.readPrintPdf. */
export type BrowserScreencastPrintResult = { type: 'print'; printId: string; title: string }
/** Confirms that a binary `UpdateViewport` control frame was applied on the host. */
export type BrowserScreencastViewportUpdatedResult = { type: 'viewportUpdated' } & Omit<
  BrowserScreencastViewportUpdate,
  'maxWidth' | 'maxHeight'
>
/** Reports a non-fatal failure applying a binary `UpdateViewport` control frame so the viewer can recover. */
export type BrowserScreencastViewportUpdateFailedResult = {
  type: 'viewportUpdateFailed'
  message: string
  requestId?: number
}
export type BrowserScreencastErrorResult = { type: 'error'; message: string }
/** Clipboard text written by a site copy handler triggered by this viewer's input. */
export type BrowserScreencastClipboardWriteResult = { type: 'clipboardWrite'; text: string }

export const BROWSER_SCREENCAST_VIEWPORT_CHANNEL = 'browser:screencastViewportApplied'
export const BROWSER_HOST_PIXEL_RATIO_CHANNEL = 'browser:hostPixelRatio'
export const BROWSER_SCREENCAST_FIT_SCALE_CHANNEL = 'browser:screencastFitScale'
export const BROWSER_SCREENCAST_VIEWPORT_READY_CHANNEL = 'browser:screencastViewportReady'

/** Main asks the hosting pane to size its webview box to an active screencast viewport (null restores desktop sizing). */
export type BrowserScreencastHostViewportEvent = {
  browserPageId: string
  size: { width: number; height: number } | null
  token?: string
}
