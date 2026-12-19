import { isPluginPanelTabKey } from '../plugins/frames/plugin-tab-key'
import { STATIC_RIGHT_SIDEBAR_TABS, type ActiveRightSidebarTab } from './ui-chrome-types'

export const DEFAULT_RIGHT_SIDEBAR_SPLIT_RATIO = 0.5
export const MIN_RIGHT_SIDEBAR_SPLIT_RATIO = 0.2
export const MAX_RIGHT_SIDEBAR_SPLIT_RATIO = 0.8

export function clampRightSidebarSplitRatio(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return undefined
  }
  return Math.min(MAX_RIGHT_SIDEBAR_SPLIT_RATIO, Math.max(MIN_RIGHT_SIDEBAR_SPLIT_RATIO, value))
}

export function parseRightSidebarSecondaryTab(
  value: unknown
): ActiveRightSidebarTab | null | undefined {
  if (value === null) {
    return null
  }
  if (typeof value !== 'string' || value === 'search') {
    return undefined
  }
  const staticTab = STATIC_RIGHT_SIDEBAR_TABS.find((tab) => tab === value)
  if (staticTab !== undefined && staticTab !== 'search') {
    return staticTab
  }
  return isPluginPanelTabKey(value) ? value : undefined
}

export function hydrateRightSidebarSplitState(ui: {
  rightSidebarSecondaryTab?: unknown
  rightSidebarSplitRatio?: unknown
}): {
  rightSidebarSecondaryTab: ActiveRightSidebarTab | null
  rightSidebarSplitRatio: number
} {
  return {
    rightSidebarSecondaryTab: parseRightSidebarSecondaryTab(ui.rightSidebarSecondaryTab) ?? null,
    rightSidebarSplitRatio:
      clampRightSidebarSplitRatio(ui.rightSidebarSplitRatio) ?? DEFAULT_RIGHT_SIDEBAR_SPLIT_RATIO
  }
}

type BotRightSidebarFields = {
  rightSidebarOpen: boolean
  rightSidebarTab: ActiveRightSidebarTab
  rightSidebarSecondaryTab: ActiveRightSidebarTab | null
}

/** Preserves a bot page's active sidebar while staging newly hydrated workspace choices for when bots are left. */
export function preserveBotRightSidebarOnHydration(
  current: BotRightSidebarFields,
  hydrated: BotRightSidebarFields
): Record<string, unknown> {
  return {
    rightSidebarOpen: current.rightSidebarOpen,
    rightSidebarOpenBeforeBots: hydrated.rightSidebarOpen,
    rightSidebarTab: current.rightSidebarTab,
    rightSidebarTabBeforeBots: hydrated.rightSidebarTab,
    rightSidebarSecondaryTab: current.rightSidebarSecondaryTab,
    rightSidebarSecondaryTabBeforeBots: hydrated.rightSidebarSecondaryTab
  }
}
