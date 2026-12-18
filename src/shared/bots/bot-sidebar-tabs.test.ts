import { describe, expect, it } from 'vitest'
import {
  BOT_SIDEBAR_TAB_MAX_COUNT,
  BOT_SIDEBAR_TAB_NAME_MAX_LENGTH,
  DEFAULT_BOT_SIDEBAR_TABS,
  createBotSidebarTab,
  deleteBotSidebarTab,
  filterEntriesByBotSidebarTab,
  isEntryVisibleInBotSidebarTab,
  normalizeBotSidebarTabs,
  reorderBotSidebarTab,
  restoreBotSidebarTab,
  rollUpBotSidebarTabSignal,
  selectBotSidebarTab,
  setBotSidebarTabMembership,
  updateBotSidebarTab
} from './bot-sidebar-tabs'
import { mapFilteredOrderToGlobalUpdates } from './bot-sidebar-tab-order'

describe('bot-sidebar-tabs persistence and invariants', () => {
  it('normalizes malformed persisted state, deduplicates ids/members, and resets dangling activeTabId', () => {
    const longName = 'x'.repeat(BOT_SIDEBAR_TAB_NAME_MAX_LENGTH + 10)
    const normalized = normalizeBotSidebarTabs({
      activeTabId: 'missing-tab',
      tabs: [
        null,
        { id: '', name: 'Empty id', entryKeys: ['local/a'] },
        { id: 't1', name: '   ', entryKeys: ['local/a'] },
        {
          id: ' t1 ',
          name: `  ${longName}  `,
          entryKeys: ['local/a', 'local/a', '  ', 42, 'remote-1/b']
        },
        { id: 't1', name: 'Duplicate id', entryKeys: ['local/c'] },
        { id: 't2', name: 'Ops', entryKeys: ['local/a'] }
      ]
    })

    expect(normalized).toEqual({
      activeTabId: null,
      tabs: [
        {
          id: 't1',
          name: 'x'.repeat(BOT_SIDEBAR_TAB_NAME_MAX_LENGTH),
          entryKeys: ['local/a', 'remote-1/b']
        },
        {
          id: 't2',
          name: 'Ops',
          entryKeys: ['local/a']
        }
      ]
    })
  })

  it('caps tab count during normalization and creation', () => {
    const oversized = Array.from({ length: BOT_SIDEBAR_TAB_MAX_COUNT + 5 }, (_, index) => ({
      id: `tab-${index}`,
      name: `Tab ${index}`,
      entryKeys: []
    }))
    const normalized = normalizeBotSidebarTabs({ activeTabId: 'tab-0', tabs: oversized })
    expect(normalized.tabs).toHaveLength(BOT_SIDEBAR_TAB_MAX_COUNT)
    expect(normalized.activeTabId).toBe('tab-0')

    const afterCreate = createBotSidebarTab(normalized, { id: 'extra', name: 'Extra' })
    expect(afterCreate).toBe(normalized)
  })

  it('supports multi-tab membership, filtering, reordering, renaming, and safe deletion', () => {
    let state = createBotSidebarTab(DEFAULT_BOT_SIDEBAR_TABS, {
      id: 'dev',
      name: 'Dev',
      entryKeys: ['local/chief', 'local/coder']
    })
    state = createBotSidebarTab(state, {
      id: 'ops',
      name: 'Ops',
      entryKeys: ['local/chief', 'remote/infra']
    })

    expect(state.activeTabId).toBe('ops')
    const entries = [
      { id: 'local/chief' },
      { id: 'local/coder' },
      { id: 'remote/infra' },
      { id: 'local/daily' }
    ]

    expect(filterEntriesByBotSidebarTab(entries, state).map((entry) => entry.id)).toEqual([
      'local/chief',
      'remote/infra'
    ])
    expect(isEntryVisibleInBotSidebarTab(state, 'local/chief')).toBe(true)
    expect(isEntryVisibleInBotSidebarTab(state, 'local/coder')).toBe(false)

    state = setBotSidebarTabMembership(state, 'ops', 'local/coder', true)
    expect(isEntryVisibleInBotSidebarTab(state, 'local/coder')).toBe(true)

    state = setBotSidebarTabMembership(state, 'ops', 'local/chief', false)
    expect(isEntryVisibleInBotSidebarTab(state, 'local/chief')).toBe(false)
    expect(state.tabs.find((tab) => tab.id === 'dev')?.entryKeys).toContain('local/chief')

    state = reorderBotSidebarTab(state, 'ops', 0)
    expect(state.tabs.map((tab) => tab.id)).toEqual(['ops', 'dev'])

    state = updateBotSidebarTab(state, 'ops', { name: '  Operations  ' })
    expect(state.tabs[0]?.name).toBe('Operations')

    state = deleteBotSidebarTab(state, 'ops')
    expect(state.activeTabId).toBeNull()
    expect(state.tabs.map((tab) => tab.id)).toEqual(['dev'])
    expect(filterEntriesByBotSidebarTab(entries, state)).toHaveLength(4)

    state = selectBotSidebarTab(state, 'nonexistent')
    expect(state.activeTabId).toBeNull()
  })

  it('rolls up tab status signals by attention > unread > working priority', () => {
    expect(rollUpBotSidebarTabSignal([])).toBeNull()
    expect(rollUpBotSidebarTabSignal([null, 'working'])).toBe('working')
    expect(rollUpBotSidebarTabSignal(['working', 'unread'])).toBe('unread')
    expect(rollUpBotSidebarTabSignal(['working', 'unread', 'attention'])).toBe('attention')
  })

  it('restores a deleted tab without reverting intervening edits or newer tab selection', () => {
    let state = createBotSidebarTab(DEFAULT_BOT_SIDEBAR_TABS, {
      id: 'a',
      name: 'Alpha',
      entryKeys: ['local/1']
    })
    state = createBotSidebarTab(state, { id: 'b', name: 'Beta', entryKeys: ['local/2'] })
    state = selectBotSidebarTab(state, 'a')
    const deletedTab = state.tabs[0]!
    state = deleteBotSidebarTab(state, 'a')
    // Intervening rename and selection change on remaining tab.
    state = updateBotSidebarTab(state, 'b', { name: 'Beta Renamed' })
    state = selectBotSidebarTab(state, 'b')

    const restored = restoreBotSidebarTab(state, deletedTab, 0, { restoreActiveIfUnset: true })
    expect(restored.tabs.map((tab) => [tab.id, tab.name])).toEqual([
      ['a', 'Alpha'],
      ['b', 'Beta Renamed']
    ])
    expect(restored.activeTabId).toBe('b')

    // When the user stayed on All after deleting an active tab, Undo restores its active state.
    const fromAll = restoreBotSidebarTab(selectBotSidebarTab(state, null), deletedTab, 0, {
      restoreActiveIfUnset: true
    })
    expect(fromAll.activeTabId).toBe('a')

    // Respects the tab limit when other tabs filled the cap in the meantime.
    const full = normalizeBotSidebarTabs({
      activeTabId: null,
      tabs: Array.from({ length: BOT_SIDEBAR_TAB_MAX_COUNT }, (_, index) => ({
        id: `t-${index}`,
        name: `T${index}`,
        entryKeys: []
      }))
    })
    expect(restoreBotSidebarTab(full, deletedTab, 0)).toBe(full)
  })

  it('maps reordered custom-tab entries onto global slots without displacing hidden rows', () => {
    const placed = [
      { id: 'h0', sidebarOrder: 0 },
      { id: 'h1', sidebarOrder: 1 },
      { id: 'h2', sidebarOrder: 2 },
      { id: 'a', sidebarOrder: 3 },
      { id: 'b', sidebarOrder: 4 }
    ]
    expect(mapFilteredOrderToGlobalUpdates(placed, ['b', 'a'])).toEqual([
      { id: 'b', sidebarOrder: 3 },
      { id: 'a', sidebarOrder: 4 }
    ])

    const interleaved = [
      { id: 'h0', sidebarOrder: 0 },
      { id: 'a', sidebarOrder: 1 },
      { id: 'h1', sidebarOrder: 2 },
      { id: 'b', sidebarOrder: 3 }
    ]
    expect(mapFilteredOrderToGlobalUpdates(interleaved, ['b', 'a'])).toEqual([
      { id: 'b', sidebarOrder: 1 },
      { id: 'a', sidebarOrder: 3 }
    ])

    // Unplaced hidden entries receive explicit global ranks so reordered items stay behind them.
    const unplaced = [{ id: 'h0' }, { id: 'h1' }, { id: 'a' }, { id: 'b' }]
    expect(mapFilteredOrderToGlobalUpdates(unplaced, ['b', 'a'])).toEqual([
      { id: 'h0', sidebarOrder: 0 },
      { id: 'h1', sidebarOrder: 1 },
      { id: 'b', sidebarOrder: 2 },
      { id: 'a', sidebarOrder: 3 }
    ])

    // Preserves non-writable (offline host) hidden ranks instead of renumbering past them.
    const withOfflineGap = [
      { id: 'a', sidebarOrder: 3, writable: true },
      { id: 'h', sidebarOrder: 4, writable: false },
      { id: 'b', sidebarOrder: 5, writable: true }
    ]
    expect(mapFilteredOrderToGlobalUpdates(withOfflineGap, ['b', 'a'])).toEqual([
      { id: 'b', sidebarOrder: 3 },
      { id: 'a', sidebarOrder: 5 }
    ])

    // Allocates writable ranks cleanly around offline anchors even when some rows were unplaced.
    const unplacedAroundOffline = [
      { id: 'a', writable: true },
      { id: 'h', sidebarOrder: 4, writable: false },
      { id: 'b', sidebarOrder: 5, writable: true }
    ]
    expect(mapFilteredOrderToGlobalUpdates(unplacedAroundOffline, ['b', 'a'])).toEqual([
      { id: 'b', sidebarOrder: 0 },
      { id: 'a', sidebarOrder: 5 }
    ])
  })
})
