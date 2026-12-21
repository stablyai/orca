import { describe, expect, it } from 'vitest'
import { build, testContext } from '../commands/workspace-layout-command.test-fixture'
import { publishWorkspaceLayout } from '../published-layout/workspace-layout-published'
import {
  applyWorkspaceLayoutRecordChange,
  diffPublishedLayouts,
  indexPublishedLayout
} from '../published-layout/workspace-layout-records'
import { readWorkspaceLayoutStreamFrame } from '../published-layout/workspace-layout-stream-frames'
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

const published = (model: ReturnType<typeof split>['model']) => {
  const workspace = model.workspaces[WORKSPACE]!
  return {
    ...publishWorkspaceLayout(workspace, model.hostId),
    closedTerminalTabs: workspace.closedTerminalTabs
  }
}

describe('a window share of some groups', () => {
  it('keeps every close with its time, marked live while main lays its tab out again', () => {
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

    const closes = full.closedTerminalTabs!
    const share = projectLayoutGroups(full, new Set([windowGroupId]))
    expect(share.closedTerminalTabs).toEqual({
      worker: closes.worker,
      reopened: { ...closes.reopened, liveInLayout: true },
      moved: { ...closes.moved, liveInLayout: true }
    })
    expect(share.tabs.map((tab) => tab.id)).not.toContain('reopened')
    expect(share.hasHiddenGroups).toBe(true)

    const whole = projectLayoutGroups(full, new Set(full.groups.map((group) => group.id)))
    expect(whole.closedTerminalTabs).toEqual(share.closedTerminalTabs)
    expect(whole).not.toHaveProperty('hasHiddenGroups')
  })

  it('carries the live mark through records frames, and the reopened tab exits on the same close', () => {
    const { context, model, windowGroupId } = split(['worker', 'reopened'], ['side'])
    const reopened = build(context, [close('reopened'), create('reopened', SIDE)], model).model
    const exited = build(
      context,
      [{ type: 'closeTabs', workspace: WORKSPACE, tabIds: ['reopened'] }],
      reopened
    ).model
    const share = (from: typeof model) =>
      projectLayoutGroups(published(from), new Set([windowGroupId]))
    const record = published(reopened).closedTerminalTabs!.reopened!

    // What the window reads: each change diffed as main sends it, through JSON and the frame reader.
    let shown = share(model)
    for (const [from, liveInLayout] of [
      [reopened, true],
      [exited, undefined]
    ] as const) {
      const next = share(from)
      const change = diffPublishedLayouts(
        WORKSPACE,
        indexPublishedLayout(shown),
        indexPublishedLayout(next),
        next
      )
      const frame = readWorkspaceLayoutStreamFrame(
        JSON.parse(JSON.stringify({ type: 'records', epoch: 'e', seq: 1, workspaces: [change] }))
      )
      expect(frame).toMatchObject({
        type: 'records',
        workspaces: [{ key: WORKSPACE, change: 'records', workspace: expect.anything() }]
      })
      shown = applyWorkspaceLayoutRecordChange(
        shown,
        frame?.type === 'records' ? frame.workspaces[0]! : change!
      )!
      expect(shown).toEqual(next)
      expect(shown.closedTerminalTabs?.reopened).toEqual(
        liveInLayout ? { ...record, liveInLayout } : record
      )
    }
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
