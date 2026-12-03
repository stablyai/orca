import { expect, it } from 'vitest'
import type { WorkspaceLayoutModel } from '../workspace-layout-model'
import type { LayoutContext } from '../workspace-layout-command-types'
import { openHotelTab } from './workspace-layout-simulator-tab'

const context: LayoutContext = {
  mintId: () => 'minted',
  mintLeafId: () => '00000000-0000-4000-8000-000000000001',
  now: () => 1
}

function workspace(worktreeId: string) {
  return { worktreeId, tabs: [], groups: [{ id: `${worktreeId}-g`, tabOrder: [] }] }
}

it('places one Hotel per workspace when two opens race, and still one in each other workspace', () => {
  let model: WorkspaceLayoutModel = {
    hostId: 'local',
    workspaces: { a: workspace('a'), b: workspace('b') },
    records: {},
    legacy: { terminalRowOwners: {} }
  }
  // Two windows' opens, each sent before either saw the other's tab.
  for (const tabId of ['hotel-1', 'hotel-2']) {
    const result = openHotelTab(
      model,
      { type: 'openHotelTab', workspace: 'a', tabId, groupId: 'a-g' },
      context
    )
    if (!result.ok) {
      throw new Error(result.code)
    }
    expect(result.result.tabId).toBe('hotel-1')
    model = result.model
  }
  expect(model.workspaces.a?.tabs.filter((tab) => tab.kind === 'hotel')).toHaveLength(1)
  expect(model.workspaces.a?.groups[0]?.tabOrder).toEqual(['hotel-1'])

  const other = openHotelTab(
    model,
    { type: 'openHotelTab', workspace: 'b', tabId: 'hotel-3', groupId: 'b-g' },
    context
  )
  expect(other.ok && other.result.tabId).toBe('hotel-3')
})
