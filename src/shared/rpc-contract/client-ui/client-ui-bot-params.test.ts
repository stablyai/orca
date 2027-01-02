import { expect, it } from 'vitest'
import { UiUpdate } from './client-ui-params'

// A rejected field drops the whole view, so a paired client's sort and filter changes would be lost silently.
it('keeps a row style, and the other bot options when it is missing or unknown', () => {
  const older = { sortBy: 'name', hidePausedBots: true, hideSleepingWorkers: false }
  const minimal = { ...older, rowStyle: 'minimal' }

  expect(UiUpdate.parse({ botSidebarView: minimal })).toEqual({ botSidebarView: minimal })
  expect(UiUpdate.parse({ botSidebarView: older })).toEqual({ botSidebarView: older })
  expect(UiUpdate.parse({ botSidebarView: { ...older, rowStyle: 'later' } })).toMatchObject({
    botSidebarView: { sortBy: 'name', hidePausedBots: true }
  })
})
