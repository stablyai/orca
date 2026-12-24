import { describe, expect, it } from 'vitest'
import { build, testContext, WS } from '../commands/workspace-layout-command.test-fixture'
import { applyLayoutCommand } from '../workspace-layout-commands'
import { LayoutApplyParams } from '../../rpc-contract/workspace-layout/workspace-layout-params'
import type { LayoutCommand } from '../workspace-layout-command-types'
import type { WorkspaceLayoutModel } from '../workspace-layout-model'

const create: LayoutCommand = { type: 'createTerminalTab', workspace: WS }

/** The first group's tab ids, which the fixture made `count` of. */
function tabIds(model: WorkspaceLayoutModel, count: number): string[] {
  const order = groups(model)[0]!.tabOrder
  if (order.length !== count) {
    throw new Error(`expected ${count} tabs`)
  }
  return order
}

function groups(model: WorkspaceLayoutModel) {
  return model.workspaces[WS]!.groups
}

function shape(model: WorkspaceLayoutModel, at = 0) {
  const { tabOrder, folders } = groups(model)[at]!
  return { tabOrder, folders: (folders ?? []).map((folder) => [folder.name, folder.tabIds]) }
}

/** Tabs a..e in one group, with a, b and c in folder F. */
function folderOfThree() {
  const context = testContext()
  const { model } = build(context, [create, create, create, create, create])
  const [a, b, c, d, e] = tabIds(model, 5)
  const grouped = build(
    context,
    [{ type: 'setTabFolder', workspace: WS, tabIds: [a, b, c], folder: { name: 'F' } }],
    model
  ).model
  return {
    context,
    model: grouped,
    ids: [a, b, c, d, e] as const,
    folderId: groups(grouped)[0]!.folders![0]!.id
  }
}

describe('tab folder placement', () => {
  it('keeps members in place when they are put in their folder again', () => {
    const { context, model, ids, folderId } = folderOfThree()
    const [a, b, c, d, e] = ids
    const again = applyLayoutCommand(
      model,
      { type: 'setTabFolder', workspace: WS, tabIds: [a], folder: { name: 'F' } },
      context
    )
    expect(again.ok && again.model).toBe(model)
    // A member stays where it is; only the tab that was outside joins, at the end of the run.
    const mixed = build(
      context,
      [{ type: 'setTabFolder', workspace: WS, tabIds: [a, e], folder: { id: folderId } }],
      model
    ).model
    expect(shape(mixed)).toEqual({ tabOrder: [a, b, c, e, d], folders: [['F', [a, b, c, e]]] })
  })

  it('puts a tab an open adds in the folder it names, in the same write', () => {
    const { context, model, ids, folderId } = folderOfThree()
    const [a, b, c, d, e] = ids
    const opened = (
      tabFolder: Extract<LayoutCommand, { type: 'createTerminalTab' }>['tabFolder']
    ) => {
      const result = applyLayoutCommand(model, { ...create, tabFolder }, context)
      if (!result.ok || !result.result.tabId) {
        throw new Error('expected an opened tab')
      }
      return { next: result.model, tabId: result.result.tabId }
    }
    const byId = opened({ id: folderId })
    expect(shape(byId.next)).toEqual({
      tabOrder: [a, b, c, byId.tabId, d, e],
      folders: [['F', [a, b, c, byId.tabId]]]
    })
    const beside = opened({ withTabId: b })
    expect(shape(beside.next).folders).toEqual([['F', [a, b, c, beside.tabId]]])
    const byName = opened({ name: ' Docs ' })
    expect(shape(byName.next).folders).toEqual([
      ['F', [a, b, c]],
      ['Docs', [byName.tabId]]
    ])
    // A folder the new tab's group does not hold joins nothing, and the tab still opens.
    const unknown = opened({ id: 'gone' })
    expect(shape(unknown.next)).toEqual({
      tabOrder: [a, b, c, d, e, unknown.tabId],
      folders: [['F', [a, b, c]]]
    })
    const outside = opened({ withTabId: d })
    expect(shape(outside.next).folders).toEqual([['F', [a, b, c]]])
    // Beside a member that sits in another group: that folder is not the new tab's group's.
    const split = build(
      context,
      [
        {
          type: 'splitGroup',
          workspace: WS,
          tabId: d,
          besideGroupId: groups(model)[0]!.id,
          direction: 'right'
        }
      ],
      model
    ).model
    const besideOther = applyLayoutCommand(
      split,
      { ...create, groupId: groups(split)[1]!.id, tabFolder: { withTabId: a } },
      context
    )
    expect(besideOther.ok && groups(besideOther.model)[1]!.folders).toBeUndefined()
    // The window's open carries the folder over the wire.
    const wire = LayoutApplyParams.safeParse({
      command: {
        type: 'openSimulatorTab',
        workspace: WS,
        tabId: 'sim',
        tabFolder: { id: folderId }
      }
    })
    expect(wire.success && wire.data.command).toMatchObject({ tabFolder: { id: folderId } })
  })

  it('gives a dropped tab the folder of the row it was dropped in', () => {
    const context = testContext()
    const { model } = build(context, [create, create, create, create])
    const [p, a, b, c] = tabIds(model, 4)
    const groupId = groups(model)[0]!.id
    const shown = build(
      context,
      [
        { type: 'setTabProps', workspace: WS, tabId: p, isPinned: true },
        { type: 'setTabFolder', workspace: WS, tabIds: [b, c], folder: { name: 'F' } }
      ],
      model
    ).model
    const folderId = groups(shown)[0]!.folders![0]!.id
    expect(shape(shown).tabOrder).toEqual([p, a, b, c])
    // The row shows p, b, c. c dropped right after p lands next to the hidden a, yet stays in F.
    const front = build(
      context,
      [
        {
          type: 'moveTab',
          workspace: WS,
          tabId: c,
          toGroupId: groupId,
          index: 1,
          afterTabId: p,
          tabFolderId: folderId
        }
      ],
      shown
    ).model
    expect(shape(front)).toEqual({ tabOrder: [p, c, b, a], folders: [['F', [c, b]]] })
    // a dropped at the edge of F's row joins F; dropped in the ungrouped row it leaves again.
    const edge = build(
      context,
      [
        {
          type: 'moveTab',
          workspace: WS,
          tabId: a,
          toGroupId: groupId,
          index: 3,
          tabFolderId: folderId
        }
      ],
      front
    ).model
    expect(shape(edge).folders).toEqual([['F', [c, b, a]]])
    const out = build(
      context,
      [
        {
          type: 'moveTab',
          workspace: WS,
          tabId: b,
          toGroupId: groupId,
          index: 1,
          tabFolderId: null
        }
      ],
      edge
    ).model
    expect(shape(out).folders).toEqual([['F', [c, a]]])
    const wire = LayoutApplyParams.safeParse({
      command: {
        type: 'moveTab',
        workspace: WS,
        tabId: a,
        toGroupId: groupId,
        index: 0,
        tabFolderId: null
      }
    })
    expect(wire.success && wire.data.command).toMatchObject({ tabFolderId: null })
  })

  it('keeps a tab in its folder when the one it was dropped in is gone', () => {
    const { context, model, ids } = folderOfThree()
    const [a, b, c] = ids
    const { model: moved } = build(
      context,
      [
        {
          type: 'moveTab',
          workspace: WS,
          tabId: c,
          toGroupId: groups(model)[0]!.id,
          index: 2,
          afterTabId: b,
          tabFolderId: 'gone'
        }
      ],
      model
    )
    expect(shape(moved).folders).toEqual([['F', [a, b, c]]])
  })

  it('joins a tab dropped from another group at the edge of a folder’s row', () => {
    const context = testContext()
    const { model } = build(context, [create, create, create, create])
    const [b1, b2, u, x] = tabIds(model, 4)
    const source = groups(model)[0]!.id
    const split = build(
      context,
      [
        { type: 'setTabFolder', workspace: WS, tabIds: [b1, b2], folder: { name: 'Build' } },
        { type: 'splitGroup', workspace: WS, tabId: x, besideGroupId: source, direction: 'right' }
      ],
      model
    ).model
    const folderId = groups(split)[0]!.folders![0]!.id
    const dropped = build(
      context,
      [
        {
          type: 'moveTab',
          workspace: WS,
          tabId: x,
          toGroupId: source,
          index: 2,
          afterTabId: b2,
          tabFolderId: folderId
        }
      ],
      split
    ).model
    expect(shape(dropped)).toEqual({ tabOrder: [b1, b2, x, u], folders: [['Build', [b1, b2, x]]] })
  })

  it('puts a pane moved out to a new tab in its tab’s folder', () => {
    const context = testContext()
    const { model, results } = build(context, [create, create, create])
    const [a, b, c] = tabIds(model, 3)
    const split = build(
      context,
      [
        {
          type: 'splitPane',
          workspace: WS,
          tabId: b,
          leafId: results[1]!.leafId!,
          direction: 'vertical'
        },
        { type: 'setTabFolder', workspace: WS, tabIds: [a, b], folder: { name: 'F' } }
      ],
      model
    )
    const moved = build(
      context,
      [{ type: 'movePaneToNewTab', workspace: WS, tabId: b, leafId: split.results[0]!.leafId! }],
      split.model
    )
    const fresh = moved.results[0]!.tabId!
    expect(shape(moved.model)).toEqual({
      tabOrder: [a, b, fresh, c],
      folders: [['F', [a, b, fresh]]]
    })
  })

  it('treats an empty color as none', () => {
    const { context, model, folderId } = folderOfThree()
    const groupId = groups(model)[0]!.id
    const update = { type: 'updateTabFolder', workspace: WS, groupId, folderId, color: '' } as const
    expect(LayoutApplyParams.safeParse({ command: update }).success).toBe(false)
    const colored = build(context, [{ ...update, color: '#ec4899' }, update], model).model
    expect(groups(colored)[0]!.folders![0]!.color).toBeUndefined()
  })
})
