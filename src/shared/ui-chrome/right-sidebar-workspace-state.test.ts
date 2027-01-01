import { describe, expect, it } from 'vitest'
import {
  normalizeRightSidebarStateByWorktree,
  parseRightSidebarWorkspaceState
} from './right-sidebar-workspace-state'

describe('parseRightSidebarWorkspaceState', () => {
  it('keeps open, tab and width of a well-formed entry', () => {
    expect(
      parseRightSidebarWorkspaceState({ open: true, tab: 'source-control', width: 420 })
    ).toEqual({ open: true, tab: 'source-control', width: 420 })
  })

  it('drops an entry without a boolean open', () => {
    expect(parseRightSidebarWorkspaceState({ tab: 'explorer' })).toBeUndefined()
    expect(parseRightSidebarWorkspaceState({ open: 'yes' })).toBeUndefined()
    expect(parseRightSidebarWorkspaceState(null)).toBeUndefined()
    expect(parseRightSidebarWorkspaceState('open')).toBeUndefined()
  })

  it('keeps the open flag when only the tab or width is bad', () => {
    expect(
      parseRightSidebarWorkspaceState({
        open: false,
        tab: 'not-a-tab',
        width: Number.NaN
      })
    ).toEqual({ open: false })
    expect(parseRightSidebarWorkspaceState({ open: false, tab: 42, width: 'wide' })).toEqual({
      open: false
    })
  })

  it('clamps width into the sidebar range', () => {
    expect(parseRightSidebarWorkspaceState({ open: true, width: 10 })).toEqual({
      open: true,
      width: 220
    })
    expect(parseRightSidebarWorkspaceState({ open: true, width: 9000 })).toEqual({
      open: true,
      width: 4000
    })
  })

  it('accepts plugin panel tabs', () => {
    expect(parseRightSidebarWorkspaceState({ open: true, tab: 'plugin:acme.tools/board' })).toEqual(
      { open: true, tab: 'plugin:acme.tools/board' }
    )
  })
})

describe('normalizeRightSidebarStateByWorktree', () => {
  it('returns an empty map for non-record input', () => {
    expect(normalizeRightSidebarStateByWorktree(undefined)).toEqual({})
    expect(normalizeRightSidebarStateByWorktree(null)).toEqual({})
    expect(normalizeRightSidebarStateByWorktree([])).toEqual({})
    expect(normalizeRightSidebarStateByWorktree('wt-a')).toEqual({})
  })

  it('keeps well-formed entries and drops the rest', () => {
    const raw = JSON.parse(
      '{"wt-a":{"open":true,"tab":"vault","width":300},"wt-b":{"open":false},"wt-c":{"tab":"vault"},"":{"open":true},"__proto__":{"open":true},"constructor":{"open":true}}'
    )
    expect(normalizeRightSidebarStateByWorktree(raw)).toEqual({
      'wt-a': { open: true, tab: 'vault', width: 300 },
      'wt-b': { open: false }
    })
  })
})
