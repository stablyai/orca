import { describe, expect, it } from 'vitest'
import { migrateStatusBarItems } from '../../status-bar/status-bar-defaults'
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

describe('retired Gemini CLI status-bar item compatibility', () => {
  it('accepts and drops gemini from older-client ui.set updates and saved profiles', () => {
    expect(
      UiUpdate.parse({
        statusBarItems: ['claude', 'gemini', 'codex'],
        statusBarUsageFormat: { template: '', byProvider: { claude: '%u', gemini: '%u' } }
      })
    ).toEqual({
      statusBarItems: ['claude', 'codex'],
      statusBarUsageFormat: { template: '', byProvider: { claude: '%u' } }
    })
    expect(migrateStatusBarItems(['claude', 'gemini', 'codex'])).toEqual(['claude', 'codex'])
  })
})
