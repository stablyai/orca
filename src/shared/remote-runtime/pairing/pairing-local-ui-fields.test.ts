import { expect, it } from 'vitest'
import { mergePairedCollapsedGroups, sharedCollapsedGroups } from './pairing-local-ui-fields'

it('exchanges project folds while keeping each device’s Bots folds', () => {
  const browser = ['project:old', 'bot-folder:browser-folder', 'bot-group:local/browser-room']
  const desktop = ['project:new', 'bot-folder:desktop-folder', 'bot-group:local/desktop-room']
  const outgoing = sharedCollapsedGroups(browser)

  expect(outgoing).toEqual(['project:old'])
  expect(mergePairedCollapsedGroups(desktop, outgoing)).toEqual([
    'project:old',
    'bot-folder:desktop-folder',
    'bot-group:local/desktop-room'
  ])
  expect(mergePairedCollapsedGroups(browser, desktop)).toEqual([
    'project:new',
    'bot-folder:browser-folder',
    'bot-group:local/browser-room'
  ])
})
