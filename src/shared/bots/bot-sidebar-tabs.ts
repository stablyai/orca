import type { BotPreviewSignal } from './bot-collapsed-preview'

export const BOT_SIDEBAR_TAB_NAME_MAX_LENGTH = 32
export const BOT_SIDEBAR_TAB_MAX_COUNT = 30
export const BOT_SIDEBAR_TAB_MAX_MEMBERS = 500

export type BotSidebarTab = {
  id: string
  name: string
  /** Host-qualified bot/group entry keys (`${hostId}/${id}`), deduplicated. */
  entryKeys: string[]
}

/** Local multi-membership filter tabs for the Bots sidebar; null activeTabId means All. */
export type BotSidebarTabsState = {
  activeTabId: string | null
  tabs: BotSidebarTab[]
}

export const DEFAULT_BOT_SIDEBAR_TABS: BotSidebarTabsState = {
  activeTabId: null,
  tabs: []
}

export function normalizeBotSidebarTabName(name: string): string {
  return name.trim().slice(0, BOT_SIDEBAR_TAB_NAME_MAX_LENGTH)
}

function normalizeEntryKeys(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    return []
  }
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') {
      continue
    }
    const key = item.trim()
    if (!key || seen.has(key)) {
      continue
    }
    seen.add(key)
    result.push(key)
    if (result.length >= BOT_SIDEBAR_TAB_MAX_MEMBERS) {
      break
    }
  }
  return result
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

export function normalizeBotSidebarTabs(value: unknown): BotSidebarTabsState {
  if (!isRecord(value)) {
    return DEFAULT_BOT_SIDEBAR_TABS
  }
  const rawTabs = Array.isArray(value.tabs) ? value.tabs : []
  const seenIds = new Set<string>()
  const tabs: BotSidebarTab[] = []
  for (const item of rawTabs) {
    if (!isRecord(item)) {
      continue
    }
    const id = typeof item.id === 'string' ? item.id.trim() : ''
    const name = typeof item.name === 'string' ? normalizeBotSidebarTabName(item.name) : ''
    if (!id || !name || seenIds.has(id)) {
      continue
    }
    seenIds.add(id)
    tabs.push({
      id,
      name,
      entryKeys: normalizeEntryKeys(item.entryKeys)
    })
    if (tabs.length >= BOT_SIDEBAR_TAB_MAX_COUNT) {
      break
    }
  }
  const activeTabId =
    typeof value.activeTabId === 'string' && seenIds.has(value.activeTabId)
      ? value.activeTabId
      : null
  return { activeTabId, tabs }
}

export function createBotSidebarTab(
  state: BotSidebarTabsState,
  input: { id: string; name: string; entryKeys?: readonly string[] },
  options: { activate?: boolean } = {}
): BotSidebarTabsState {
  const id = input.id.trim()
  const name = normalizeBotSidebarTabName(input.name)
  if (!id || !name || state.tabs.length >= BOT_SIDEBAR_TAB_MAX_COUNT) {
    return state
  }
  if (state.tabs.some((tab) => tab.id === id)) {
    return state
  }
  const tab: BotSidebarTab = {
    id,
    name,
    entryKeys: normalizeEntryKeys(input.entryKeys ?? [])
  }
  return {
    activeTabId: options.activate === false ? state.activeTabId : tab.id,
    tabs: [...state.tabs, tab]
  }
}

export function updateBotSidebarTab(
  state: BotSidebarTabsState,
  tabId: string,
  patch: { name?: string; entryKeys?: readonly string[] }
): BotSidebarTabsState {
  let changed = false
  const tabs = state.tabs.map((tab) => {
    if (tab.id !== tabId) {
      return tab
    }
    const nextName = patch.name !== undefined ? normalizeBotSidebarTabName(patch.name) : tab.name
    if (!nextName) {
      return tab
    }
    const nextEntryKeys =
      patch.entryKeys !== undefined ? normalizeEntryKeys(patch.entryKeys) : tab.entryKeys
    if (
      nextName === tab.name &&
      nextEntryKeys.length === tab.entryKeys.length &&
      nextEntryKeys.every((key, index) => key === tab.entryKeys[index])
    ) {
      return tab
    }
    changed = true
    return { ...tab, name: nextName, entryKeys: nextEntryKeys }
  })
  return changed ? { ...state, tabs } : state
}

export function deleteBotSidebarTab(
  state: BotSidebarTabsState,
  tabId: string
): BotSidebarTabsState {
  const tabs = state.tabs.filter((tab) => tab.id !== tabId)
  if (tabs.length === state.tabs.length) {
    return state
  }
  return {
    activeTabId: state.activeTabId === tabId ? null : state.activeTabId,
    tabs
  }
}

/** Reinserts a deleted tab at its prior slot without reverting edits made to other tabs since deletion. */
export function restoreBotSidebarTab(
  state: BotSidebarTabsState,
  tab: BotSidebarTab,
  atIndex: number,
  options: { restoreActiveIfUnset?: boolean } = {}
): BotSidebarTabsState {
  const id = tab.id.trim()
  const name = normalizeBotSidebarTabName(tab.name)
  if (
    !id ||
    !name ||
    state.tabs.length >= BOT_SIDEBAR_TAB_MAX_COUNT ||
    state.tabs.some((existing) => existing.id === id)
  ) {
    return state
  }
  const bounded = Math.max(0, Math.min(state.tabs.length, Math.trunc(atIndex)))
  const restored: BotSidebarTab = {
    id,
    name,
    entryKeys: normalizeEntryKeys(tab.entryKeys)
  }
  const tabs = [...state.tabs]
  tabs.splice(bounded, 0, restored)
  const activeTabId =
    options.restoreActiveIfUnset && state.activeTabId === null ? id : state.activeTabId
  return { activeTabId, tabs }
}

export function selectBotSidebarTab(
  state: BotSidebarTabsState,
  tabId: string | null
): BotSidebarTabsState {
  const resolved = tabId !== null && state.tabs.some((tab) => tab.id === tabId) ? tabId : null
  return resolved === state.activeTabId ? state : { ...state, activeTabId: resolved }
}

export function reorderBotSidebarTab(
  state: BotSidebarTabsState,
  tabId: string,
  toIndex: number
): BotSidebarTabsState {
  const fromIndex = state.tabs.findIndex((tab) => tab.id === tabId)
  if (fromIndex === -1 || state.tabs.length <= 1) {
    return state
  }
  const bounded = Math.max(0, Math.min(state.tabs.length - 1, Math.trunc(toIndex)))
  if (bounded === fromIndex) {
    return state
  }
  const tabs = [...state.tabs]
  const [moved] = tabs.splice(fromIndex, 1)
  tabs.splice(bounded, 0, moved!)
  return { ...state, tabs }
}

export function setBotSidebarTabMembership(
  state: BotSidebarTabsState,
  tabId: string,
  entryKey: string,
  member: boolean
): BotSidebarTabsState {
  const key = entryKey.trim()
  if (!key) {
    return state
  }
  const tab = state.tabs.find((candidate) => candidate.id === tabId)
  if (!tab) {
    return state
  }
  const currentlyIn = tab.entryKeys.includes(key)
  if (currentlyIn === member) {
    return state
  }
  if (member && tab.entryKeys.length >= BOT_SIDEBAR_TAB_MAX_MEMBERS) {
    return state
  }
  const entryKeys = member ? [...tab.entryKeys, key] : tab.entryKeys.filter((item) => item !== key)
  return updateBotSidebarTab(state, tabId, { entryKeys })
}

export function findActiveBotSidebarTab(state: BotSidebarTabsState): BotSidebarTab | null {
  if (state.activeTabId === null) {
    return null
  }
  return state.tabs.find((tab) => tab.id === state.activeTabId) ?? null
}

export function isEntryVisibleInBotSidebarTab(
  state: BotSidebarTabsState,
  entryKey: string
): boolean {
  const active = findActiveBotSidebarTab(state)
  return active === null || active.entryKeys.includes(entryKey)
}

export function filterEntriesByBotSidebarTab<E extends { id: string }>(
  entries: readonly E[],
  state: BotSidebarTabsState
): E[] {
  const active = findActiveBotSidebarTab(state)
  if (active === null) {
    return [...entries]
  }
  const allowed = new Set(active.entryKeys)
  return entries.filter((entry) => allowed.has(entry.id))
}

const SIGNAL_PRIORITY: Record<Exclude<BotPreviewSignal, null>, number> = {
  attention: 0,
  unread: 1,
  working: 2
}

/** Highest-priority signal across a tab's entries: attention > unread > working. */
export function rollUpBotSidebarTabSignal(signals: readonly BotPreviewSignal[]): BotPreviewSignal {
  let best: BotPreviewSignal = null
  for (const signal of signals) {
    if (signal === null) {
      continue
    }
    if (best === null || SIGNAL_PRIORITY[signal] < SIGNAL_PRIORITY[best]) {
      best = signal
      if (best === 'attention') {
        break
      }
    }
  }
  return best
}
