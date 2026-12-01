import type { BrowserPageAnnotation } from '../element-grab/browser-grab-types'
import type {
  BrowserCertificateFailure,
  BrowserPage,
  BrowserWorkspace
} from '../workspaces/browser-workspace-types'

/** What the main renderer publishes so a popout window can mirror one page. */
export type BrowserPopoutSnapshot = {
  pageId: string
  page: BrowserPage
  workspace: BrowserWorkspace
  annotations: BrowserPageAnnotation[]
  certificateFailure: BrowserCertificateFailure | null
}

/** Store writes a popout forwards (the *Tab* aliases delegate to these, so they are not listed)  to the main renderer, which owns and persists browser state. */
export const BROWSER_POPOUT_FORWARDED_ACTIONS = [
  'updateBrowserPageState',
  'setBrowserPageUrl',
  'setBrowserPageCertificateFailure',
  'setBrowserPageAudible',
  'setBrowserPageViewportPreset',
  'addBrowserHistoryEntry',
  'addBrowserPageAnnotation',
  'updateBrowserPageAnnotation',
  'deleteBrowserPageAnnotation',
  'clearBrowserPageAnnotations',
  'invalidateBrowserPageAnnotationGeometry',
  'removeDeliveredBrowserPageAnnotations'
] as const

export type BrowserPopoutForwardedAction = (typeof BROWSER_POPOUT_FORWARDED_ACTIONS)[number]

export type BrowserPopoutIntent = {
  action: BrowserPopoutForwardedAction
  args: unknown[]
}

function isForwardedAction(action: string): action is BrowserPopoutForwardedAction {
  return BROWSER_POPOUT_FORWARDED_ACTIONS.some((candidate) => candidate === action)
}

export function isBrowserPopoutIntent(value: unknown): value is BrowserPopoutIntent {
  if (!value || typeof value !== 'object' || !('action' in value) || !('args' in value)) {
    return false
  }
  const { action, args } = value
  return (
    typeof action === 'string' &&
    isForwardedAction(action) &&
    Array.isArray(args) &&
    args.length <= 4
  )
}

export type BrowserPopoutOpenChange = { pageId: string; open: boolean }
export type BrowserPopoutStateRequest = { pageId: string }
export type BrowserPopoutIntentMessage = { pageId: string; intent: BrowserPopoutIntent }
