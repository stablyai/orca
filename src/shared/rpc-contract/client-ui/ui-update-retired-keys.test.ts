import { describe, expect, it } from 'vitest'
import { UiUpdate } from './client-ui-params'

describe('ui.set from a client of the reverted Group by Host build', () => {
  it('keeps the rest of the update and never restores Host grouping', () => {
    expect(UiUpdate.parse({ groupByHost: false, groupBy: 'workspace-status' })).toEqual({
      groupBy: 'workspace-status'
    })
    expect(UiUpdate.parse({ groupByHost: true, groupBy: 'host', sidebarOpen: true })).toEqual({
      sidebarOpen: true
    })
  })
})

describe('ui.set statusBarItems forward compatibility', () => {
  it('keeps known status bar items when a newer viewer sends an unknown item id', () => {
    expect(UiUpdate.parse({ statusBarItems: ['claude', 'future-provider', 'ports'] })).toEqual({
      statusBarItems: ['claude', 'ports']
    })
    expect(UiUpdate.parse({ statusBarItems: [] })).toEqual({ statusBarItems: [] })
    expect(UiUpdate.parse({ statusBarItems: ['future-provider'] })).toEqual({})
  })
})
