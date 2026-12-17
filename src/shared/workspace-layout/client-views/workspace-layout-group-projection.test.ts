import { describe, expect, it } from 'vitest'
import { build, testContext } from '../commands/workspace-layout-command.test-fixture'
import { publishWorkspaceLayout } from '../published-layout/workspace-layout-published'
import type { LayoutCommand } from '../workspace-layout-command-types'
import { projectLayoutGroups } from './workspace-layout-group-projection'

const WORKSPACE = 'folder:release'
const SIDE = 'side-group'

const create = (tabId: string, groupId?: string): LayoutCommand => ({
  type: 'createTerminalTab',
  workspace: WORKSPACE,
  tabId,
  ...(groupId ? { groupId } : {})
})

const close = (tabId: string): LayoutCommand => ({
  type: 'closeTabs',
  workspace: WORKSPACE,
  tabIds: [tabId],
  recordClose: 'user'
})

/** The first group holds `shown`; the side group beside it, which another window draws, holds `side`. */
function split(shown: readonly string[], side: readonly string[]) {
  const context = testContext()
  const { model } = build(
    context,
    shown.map((tabId) => create(tabId))
  )
  const windowGroupId = model.workspaces[WORKSPACE]!.groups[0]!.id
  const commands: LayoutCommand[] = [
    {
      type: 'createEmptyGroup',
      workspace: WORKSPACE,
      groupId: SIDE,
      split: { besideGroupId: windowGroupId, direction: 'right' }
    },
    ...side.map((tabId) => create(tabId, SIDE))
  ]
  return { context, model: build(context, commands, model).model, windowGroupId }
}

const published = (model: ReturnType<typeof split>['model']) =>
  publishWorkspaceLayout(model.workspaces[WORKSPACE]!, model.hostId)

describe('a window share of some groups', () => {
  it('keeps only closes of tabs main lays out in no group', () => {
    const { context, model, windowGroupId } = split(['worker', 'reopened', 'moved'], ['side'])
    const after = build(
      context,
      [
        close('worker'),
        close('reopened'),
        create('reopened', SIDE),
        close('moved'),
        create('moved')
      ],
      model
    ).model
    const full = published(after)
    expect(Object.keys(full.closedTerminalTabs ?? {}).sort()).toEqual([
      'moved',
      'reopened',
      'worker'
    ])

    const share = projectLayoutGroups(full, new Set([windowGroupId]))
    expect(Object.keys(share.closedTerminalTabs ?? {})).toEqual(['worker'])
    expect(share.tabs.map((tab) => tab.id)).not.toContain('reopened')
    expect(share.hasHiddenGroups).toBe(true)

    const whole = projectLayoutGroups(full, new Set(full.groups.map((group) => group.id)))
    expect(Object.keys(whole.closedTerminalTabs ?? {})).toEqual(['worker'])
    expect(whole).not.toHaveProperty('hasHiddenGroups')
  })

  it('drops the closes record when every closed tab is laid out again', () => {
    const { context, model, windowGroupId } = split(['worker', 'reopened'], ['side'])
    const after = build(context, [close('reopened'), create('reopened', SIDE)], model).model

    expect(projectLayoutGroups(published(after), new Set([windowGroupId]))).not.toHaveProperty(
      'closedTerminalTabs'
    )
  })

  it('is no news to this window when tabs come and go inside a hidden group', () => {
    const { context, model, windowGroupId } = split(['worker'], ['side'])
    const share = (from: typeof model) =>
      projectLayoutGroups(published(from), new Set([windowGroupId]))
    const added = build(context, [create('second', SIDE)], model).model
    const removed = build(
      context,
      [{ type: 'closeTabs', workspace: WORKSPACE, tabIds: ['second'] }],
      added
    ).model

    expect(share(added)).toEqual(share(model))
    expect(share(removed)).toEqual(share(model))
  })
})
