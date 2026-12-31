import { isPlainRecord } from '../../validation/plain-record'

export const BOT_PAGE_PANEL_MIN_WIDTH = 220
export const BOT_PAGE_MIN_CHAT_WIDTH = 320
export const BOT_PAGE_PANEL_FALLBACK_MAX_WIDTH = 2000
export const BOT_PAGE_PANEL_MAX_SAVED_WIDTH = 4000
export const BOT_PAGE_LAYOUT_MAX_ENTRIES = 200

/**
 * Persisted layout preferences for bot pages (individual bots and bot groups).
 * - `hiddenChatWorkspaceKeys`: physical folder workspace keys (`folder:...`) whose chat pane is
 *   hidden so the side/plugin panel uses the full workspace width.
 * - `panelWidth`: remembered split width (px) for a bot page's side/plugin panel when both panes
 *   are visible; null falls back to Orca's shared `rightSidebarWidth`.
 */
export type BotPageLayoutPreferences = {
  hiddenChatWorkspaceKeys: string[]
  panelWidth: number | null
}

export const DEFAULT_BOT_PAGE_LAYOUT: BotPageLayoutPreferences = {
  hiddenChatWorkspaceKeys: [],
  panelWidth: null
}

type BotPagePaneVisibilityInput = {
  /** True only on an active bot or bot-group page showing workspace chrome (not settings/creation). */
  isBotPage: boolean
  /** True when the side/right pane is open with a visible tab (e.g., Home or a plugin tab). */
  hasOpenSidePane: boolean
  /** True when persisted preferences request hiding the chat pane on this bot page. */
  chatPaneHiddenPreference: boolean
  /** True when the active side/right tab is a plugin panel tab. */
  activeSideTabIsPlugin?: boolean
}

export type BotPagePaneVisibility = {
  /** Guaranteed true whenever `showSidePane` is false so a bot page can never render blank. */
  showChatPane: boolean
  showSidePane: boolean
  isSidePaneMaximized: boolean
  isPluginTabMaximized: boolean
  canToggleChatPane: boolean
}

type BotPageShortcutGateInput = {
  isBotPage: boolean
  workspaceChromeActive: boolean
  hasOpenSidePane: boolean
  hasModalOverlay: boolean
}

function clampSavedPanelWidth(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return null
  }
  const rounded = Math.round(value)
  return Math.min(BOT_PAGE_PANEL_MAX_SAVED_WIDTH, Math.max(BOT_PAGE_PANEL_MIN_WIDTH, rounded))
}

function normalizeHiddenChatWorkspaceKeys(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return []
  }
  const deduped: string[] = []
  const seen = new Set<string>()
  for (const entry of value) {
    if (typeof entry !== 'string') {
      continue
    }
    const trimmed = entry.trim()
    if (trimmed.length === 0 || seen.has(trimmed)) {
      continue
    }
    seen.add(trimmed)
    deduped.push(trimmed)
  }
  if (deduped.length <= BOT_PAGE_LAYOUT_MAX_ENTRIES) {
    return deduped
  }
  return deduped.slice(deduped.length - BOT_PAGE_LAYOUT_MAX_ENTRIES)
}

/** Sanitize persisted or relayed bot-page layout preferences; malformed input falls back safely. */
export function normalizeBotPageLayout(value: unknown): BotPageLayoutPreferences {
  if (!isPlainRecord(value)) {
    return DEFAULT_BOT_PAGE_LAYOUT
  }
  return {
    hiddenChatWorkspaceKeys: normalizeHiddenChatWorkspaceKeys(value.hiddenChatWorkspaceKeys),
    panelWidth: clampSavedPanelWidth(value.panelWidth)
  }
}

export function botPageLayoutEqual(
  a: BotPageLayoutPreferences,
  b: BotPageLayoutPreferences
): boolean {
  if (a === b) {
    return true
  }
  if (a.panelWidth !== b.panelWidth) {
    return false
  }
  if (a.hiddenChatWorkspaceKeys.length !== b.hiddenChatWorkspaceKeys.length) {
    return false
  }
  return a.hiddenChatWorkspaceKeys.every((key, index) => key === b.hiddenChatWorkspaceKeys[index])
}

export function isBotPageChatHidden(
  layout: BotPageLayoutPreferences,
  workspaceKey: string | null
): boolean {
  if (!workspaceKey) {
    return false
  }
  return layout.hiddenChatWorkspaceKeys.includes(workspaceKey)
}

export function withBotPageChatHidden(
  layout: BotPageLayoutPreferences,
  workspaceKey: string,
  hidden: boolean
): BotPageLayoutPreferences {
  const trimmed = workspaceKey.trim()
  if (trimmed.length === 0) {
    return layout
  }
  const currentlyHidden = layout.hiddenChatWorkspaceKeys.includes(trimmed)
  if (currentlyHidden === hidden) {
    return layout
  }
  if (!hidden) {
    return {
      ...layout,
      hiddenChatWorkspaceKeys: layout.hiddenChatWorkspaceKeys.filter((key) => key !== trimmed)
    }
  }
  const nextKeys = [...layout.hiddenChatWorkspaceKeys, trimmed]
  return {
    ...layout,
    hiddenChatWorkspaceKeys:
      nextKeys.length > BOT_PAGE_LAYOUT_MAX_ENTRIES
        ? nextKeys.slice(nextKeys.length - BOT_PAGE_LAYOUT_MAX_ENTRIES)
        : nextKeys
  }
}

export function withBotPagePanelWidth(
  layout: BotPageLayoutPreferences,
  width: number | null
): BotPageLayoutPreferences {
  const nextWidth = width === null ? null : clampSavedPanelWidth(width)
  if (layout.panelWidth === nextWidth) {
    return layout
  }
  return {
    ...layout,
    panelWidth: nextWidth
  }
}

/** Explicit right-sidebar close exits maximized mode so reopening restores the split view. */
export function clearBotPageChatHiddenOnSidePaneClose(
  layout: BotPageLayoutPreferences,
  workspaceKey: string | null
): BotPageLayoutPreferences {
  if (!workspaceKey) {
    return layout
  }
  return withBotPageChatHidden(layout, workspaceKey, false)
}

/** Compute split-mode panel bounds while preserving room for the chat pane and sidebars. */
export function clampBotPagePanelWidth({
  desiredWidth,
  containerWidth,
  occupiedWidth,
  minPanelWidth = BOT_PAGE_PANEL_MIN_WIDTH,
  minChatWidth = BOT_PAGE_MIN_CHAT_WIDTH
}: {
  desiredWidth: number
  containerWidth: number | null | undefined
  occupiedWidth: number
  minPanelWidth?: number
  minChatWidth?: number
}): { maxWidth: number; renderedWidth: number } {
  const maxWidth =
    typeof containerWidth === 'number' && Number.isFinite(containerWidth)
      ? Math.max(minPanelWidth, containerWidth - minChatWidth - occupiedWidth)
      : BOT_PAGE_PANEL_FALLBACK_MAX_WIDTH
  const safeDesired =
    typeof desiredWidth === 'number' && Number.isFinite(desiredWidth) ? desiredWidth : minPanelWidth
  return {
    maxWidth,
    renderedWidth: Math.min(maxWidth, Math.max(minPanelWidth, safeDesired))
  }
}

/** Resolve effective pane visibility with a strict invariant that chat never hides without an open side pane. */
export function resolveBotPagePaneVisibility(
  input: BotPagePaneVisibilityInput
): BotPagePaneVisibility {
  const canToggleChatPane = input.isBotPage && input.hasOpenSidePane
  const isSidePaneMaximized = canToggleChatPane && input.chatPaneHiddenPreference
  const showChatPane = !isSidePaneMaximized
  const showSidePane = input.hasOpenSidePane
  return {
    showChatPane,
    showSidePane,
    isSidePaneMaximized,
    isPluginTabMaximized: isSidePaneMaximized && input.activeSideTabIsPlugin === true,
    canToggleChatPane
  }
}

export function canToggleBotPageChatPaneShortcut(input: BotPageShortcutGateInput): boolean {
  return (
    input.isBotPage &&
    input.workspaceChromeActive &&
    input.hasOpenSidePane &&
    !input.hasModalOverlay
  )
}

export function toggleBotPageChatPaneInLayout(
  layout: BotPageLayoutPreferences,
  input: BotPageShortcutGateInput & { workspaceKey: string | null }
): { layout: BotPageLayoutPreferences; changed: boolean } {
  if (!input.workspaceKey || !canToggleBotPageChatPaneShortcut(input)) {
    return { layout, changed: false }
  }
  const currentlyHidden = isBotPageChatHidden(layout, input.workspaceKey)
  const next = withBotPageChatHidden(layout, input.workspaceKey, !currentlyHidden)
  return { layout: next, changed: next !== layout }
}
