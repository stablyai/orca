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
