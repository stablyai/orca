// Surfaces inside Orca's main window that either consume horizontal two-finger swipes themselves
// or route history steps to a nested surface instead of workspace history.
//
// Third-party widgets (xterm, Monaco, CodeMirror) render their own root nodes, so they are matched
// by selector alongside `data-orca-history-swipe-ignore`.

/** Surfaces that consume horizontal two-finger swipes themselves: terminals, editors, boards, and sliders. */
export const HISTORY_SWIPE_EXCLUDED_SURFACE_SELECTOR = [
  '.xterm',
  '.monaco-editor',
  '.monaco-diff-editor',
  '[data-combined-diff-viewport]',
  '.cm-editor',
  '[data-workspace-board-sheet]',
  '[data-workspace-board-lane-grid]',
  '[data-workspace-board-selection-surface]',
  'input[type="range"]',
  '[role="slider"]'
].join(', ')

/** Streamed remote browser frame whose navigation history lives on the remote host. */
export const REMOTE_BROWSER_FRAME_SELECTOR = '[data-testid="remote-browser-frame"]'
/** Attribute stamped on the remote browser pane holding the streamed frame above. */
export const REMOTE_BROWSER_PAGE_ID_ATTRIBUTE = 'data-browser-annotate-page'

/** Attribute stamped on an open BotItemPaneFrame with its instance identifier. */
export const BOT_ITEM_PANE_ATTRIBUTE = 'data-bot-item-pane'

/** True when the swipe landed on a surface that owns horizontal swipes itself. */
export function swipeLandingIsExcluded(path: readonly EventTarget[]): boolean {
  for (const target of path) {
    if (target instanceof Element && target.matches(HISTORY_SWIPE_EXCLUDED_SURFACE_SELECTOR)) {
      return true
    }
  }
  return false
}

/** The browser page id when a swipe lands on a streamed remote browser frame, or null elsewhere. */
export function swipeLandingRemotePageId(path: readonly EventTarget[]): string | null {
  const overFrame = path.some(
    (target) => target instanceof Element && target.matches(REMOTE_BROWSER_FRAME_SELECTOR)
  )
  if (!overFrame) {
    return null
  }
  for (const target of path) {
    if (!(target instanceof Element)) {
      continue
    }
    const pageId = target.getAttribute(REMOTE_BROWSER_PAGE_ID_ATTRIBUTE)
    if (pageId) {
      return pageId
    }
  }
  return null
}

/** The open bot item pane id when a swipe lands inside a BotItemPane, or null elsewhere. */
export function swipeLandingBotItemPaneId(path: readonly EventTarget[]): string | null {
  for (const target of path) {
    if (!(target instanceof Element) || !target.hasAttribute(BOT_ITEM_PANE_ATTRIBUTE)) {
      continue
    }
    const paneId = target.getAttribute(BOT_ITEM_PANE_ATTRIBUTE)
    if (paneId) {
      return paneId
    }
  }
  return null
}
