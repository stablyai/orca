import { describe, expect, it } from 'vitest'
import { parseWorkspaceSession } from '../../workspace-session/workspace-session-schema'
import type { WorkspaceSessionState } from '../../workspace-session/workspace-session-state-types'
import {
  asLoaded,
  build,
  terminalTab,
  testContext,
  WS
} from '../commands/workspace-layout-command.test-fixture'
import { loadWorkspaceLayout } from '../persistence/workspace-layout-load'
import { saveWorkspaceLayout } from '../persistence/workspace-layout-save'
import { saveWorkspaceFieldsForViewRecord } from '../persistence/workspace-layout-save-view-fields'
import { applyLayoutCommand } from '../workspace-layout-commands'
import { LayoutApplyParams } from '../../rpc-contract/workspace-layout/workspace-layout-params'
import type { LayoutCommand } from '../workspace-layout-command-types'
import type { WorkspaceLayoutModel } from '../workspace-layout-model'

const create: LayoutCommand = { type: 'createTerminalTab', workspace: WS }

function fiveTabs() {
  const context = testContext()
  const { model } = build(context, [create, create, create, create, create])
  const [a, b, c, d, e] = model.workspaces[WS]!.groups[0]!.tabOrder
  if (!a || !b || !c || !d || !e) {
    throw new Error('expected five tabs')
  }
  return { context, model, ids: [a, b, c, d, e] as const }
}

function group(model: WorkspaceLayoutModel) {
  return model.workspaces[WS]!.groups[0]!
}

function folderOrder(model: WorkspaceLayoutModel) {
  const { tabOrder, folders } = group(model)
  return { tabOrder, folders: (folders ?? []).map((folder) => [folder.name, folder.tabIds]) }
}

describe('tab folders', () => {
  it('gathers new members after the first one and keeps every rule on later commands', () => {
    const { context, model, ids } = fiveTabs()
    const [a, b, c, d, e] = ids
    const grouped = build(
      context,
      [{ type: 'setTabFolder', workspace: WS, tabIds: [b, d], folder: { name: ' Workers ' } }],
      model
    ).model
    expect(folderOrder(grouped)).toEqual({
      tabOrder: [a, b, d, c, e],
      folders: [['Workers', [b, d]]]
    })

    // By name: the same folder; it joins at the end of the run.
    const joined = build(
      context,
      [{ type: 'setTabFolder', workspace: WS, tabIds: [e], folder: { name: 'Workers' } }],
      grouped
    ).model
    expect(folderOrder(joined)).toEqual({
      tabOrder: [a, b, d, e, c],
      folders: [['Workers', [b, d, e]]]
    })

    // A tab dropped between two members joins; a member dropped away from the run leaves.
    const droppedIn = build(
      context,
      [{ type: 'moveTab', workspace: WS, tabId: a, toGroupId: group(joined).id, index: 1 }],
      joined
    ).model
    expect(folderOrder(droppedIn).folders).toEqual([['Workers', [b, a, d, e]]])
    const draggedOut = build(
      context,
      [{ type: 'moveTab', workspace: WS, tabId: d, toGroupId: group(joined).id, index: 4 }],
      droppedIn
    ).model
    expect(folderOrder(draggedOut)).toEqual({
      tabOrder: [b, a, e, c, d],
      folders: [['Workers', [b, a, e]]]
    })

    // Taking a middle member out leaves it just after the run.
    const removed = build(
      context,
      [{ type: 'setTabFolder', workspace: WS, tabIds: [a], folder: null }],
      draggedOut
    ).model
    expect(folderOrder(removed)).toEqual({
      tabOrder: [b, e, a, c, d],
      folders: [['Workers', [b, e]]]
    })

    // Pinning drops a member; closing the last members drops the folder.
    const pinned = build(
      context,
      [{ type: 'setTabProps', workspace: WS, tabId: b, isPinned: true }],
      removed
    ).model
    expect(folderOrder(pinned).folders).toEqual([['Workers', [e]]])
    const closed = build(context, [{ type: 'closeTabs', workspace: WS, tabIds: [e] }], pinned).model
    expect(group(closed).folders).toBeUndefined()
  })

  it('drops a member moved to another group, and refuses folders across groups or with pins', () => {
    const { context, model, ids } = fiveTabs()
    const [a, b, c] = ids
    const { model: grouped } = build(
      context,
      [{ type: 'setTabFolder', workspace: WS, tabIds: [a, b], folder: { name: 'W' } }],
      model
    )
    const split = build(
      context,
      [
        {
          type: 'splitGroup',
          workspace: WS,
          tabId: b,
          besideGroupId: group(model).id,
          direction: 'right'
        }
      ],
      grouped
    ).model
    const groups = split.workspaces[WS]!.groups
    expect(groups[0]!.folders).toEqual([
      { id: group(grouped).folders![0]!.id, name: 'W', tabIds: [a] }
    ])
    expect(groups[1]!.folders).toBeUndefined()
    const across = applyLayoutCommand(
      split,
      { type: 'setTabFolder', workspace: WS, tabIds: [a, b], folder: { name: 'X' } },
      context
    )
    expect(across).toEqual({ ok: false, code: 'invalid_params' })
    const pinned = build(
      context,
      [{ type: 'setTabProps', workspace: WS, tabId: c, isPinned: true }],
      split
    )
    const withPin = applyLayoutCommand(
      pinned.model,
      { type: 'setTabFolder', workspace: WS, tabIds: [c], folder: { name: 'X' } },
      context
    )
    expect(withPin).toEqual({ ok: false, code: 'tab_pinned' })
  })

  it('survives save, the session schema and load, and older or corrupt sessions still load', () => {
    const { context, model, ids } = fiveTabs()
    const [a, b, c] = ids
    const { model: grouped } = build(
      context,
      [{ type: 'setTabFolder', workspace: WS, tabIds: [b, c], folder: { name: 'Run 7' } }],
      model
    )
    // What reaches disk: the profile documents are JSON, so an undefined field is a missing one.
    const saved: WorkspaceSessionState = JSON.parse(
      JSON.stringify(saveWorkspaceLayout(asLoaded(grouped)))
    )
    const load = (session: unknown) => {
      const parsed = parseWorkspaceSession(session)
      if (!parsed.ok) {
        throw new Error(parsed.error)
      }
      return loadWorkspaceLayout(grouped.hostId, parsed.value, {
        mintId: () => 'minted',
        mintLeafId: () => '00000000-0000-4000-8000-000000000999'
      }).layout.workspaces[WS]!.groups[0]!
    }
    expect(load(saved)).toEqual(group(grouped))
    expect(group(grouped).folders).toEqual([
      { id: group(grouped).folders![0]!.id, name: 'Run 7', tabIds: [b, c] }
    ])

    const withFolders = (folders: unknown) => ({
      ...saved,
      tabGroups: { [WS]: [{ ...saved.tabGroups![WS]![0]!, folders }] }
    })
    expect(load(withFolders(undefined))).toEqual({
      id: group(grouped).id,
      tabOrder: [a, b, c, ids[3], ids[4]]
    })
    expect(load(withFolders(4)).folders).toBeUndefined()
    // A corrupt, blank-named or duplicate folder drops alone; a long name is cut to the limit.
    expect(
      load(
        withFolders([
          { id: 7, tabIds: 'x' },
          { id: 'blank', name: '   ', tabIds: [a] },
          { id: 'long', name: `  ${'n'.repeat(150)}  `, tabIds: [b] },
          { id: 'long', name: 'Again', tabIds: [c] }
        ])
      ).folders
    ).toEqual([{ id: 'long', name: 'n'.repeat(100), tabIds: [b] }])
    // A stale member is dropped and a scattered folder is gathered at its first member.
    expect(load(withFolders([{ id: 'f', name: 'F', tabIds: ['gone', a, c] }]))).toEqual({
      id: group(grouped).id,
      tabOrder: [a, c, b, ids[3], ids[4]],
      folders: [{ id: 'f', name: 'F', tabIds: [a, c] }]
    })
  })

  it('keeps a chosen color through commands, save and load until null clears it', () => {
    const { context, model, ids } = fiveTabs()
    const [a, b, c] = ids
    const grouped = build(
      context,
      [{ type: 'setTabFolder', workspace: WS, tabIds: [b, c], folder: { name: 'Run 7' } }],
      model
    ).model
    const groupId = group(grouped).id
    const folderId = group(grouped).folders![0]!.id
    const update = (fields: { name?: string; color?: string | null }) =>
      ({ type: 'updateTabFolder', workspace: WS, groupId, folderId, ...fields }) as const
    // The color crosses the RPC boundary as a tab's does.
    const params = LayoutApplyParams.safeParse({ command: update({ color: '#ec4899' }) })
    expect(params.success && params.data.command).toEqual(update({ color: '#ec4899' }))

    const colored = build(context, [update({ color: '#ec4899' })], grouped).model
    // Renames, joins and drags rebuild the folder without losing its color.
    const reworked = build(
      context,
      [
        update({ name: 'Run 8' }),
        { type: 'setTabFolder', workspace: WS, tabIds: [a], folder: { id: folderId } },
        { type: 'moveTab', workspace: WS, tabId: c, toGroupId: groupId, index: 4 }
      ],
      colored
    ).model
    expect(group(reworked).folders).toEqual([
      { id: folderId, name: 'Run 8', color: '#ec4899', tabIds: [b, a] }
    ])

    const saved: WorkspaceSessionState = JSON.parse(
      JSON.stringify(saveWorkspaceLayout(asLoaded(reworked)))
    )
    const load = (session: unknown) => {
      const parsed = parseWorkspaceSession(session)
      if (!parsed.ok) {
        throw new Error(parsed.error)
      }
      return loadWorkspaceLayout(reworked.hostId, parsed.value, {
        mintId: () => 'minted',
        mintLeafId: () => '00000000-0000-4000-8000-000000000999'
      }).layout.workspaces[WS]!.groups[0]!
    }
    expect(load(saved)).toEqual(group(reworked))
    // A corrupt color drops alone; the folder stays.
    const savedFolder = saved.tabGroups![WS]![0]!.folders![0]!
    expect(
      load({
        ...saved,
        tabGroups: {
          [WS]: [{ ...saved.tabGroups![WS]![0]!, folders: [{ ...savedFolder, color: 7 }] }]
        }
      }).folders
    ).toEqual([{ id: folderId, name: 'Run 8', tabIds: [b, a] }])

    const cleared = build(context, [update({ color: null })], reworked).model
    expect(group(cleared).folders).toEqual([{ id: folderId, name: 'Run 8', tabIds: [b, a] }])
    // Clearing a color that is not set writes nothing.
    const again = applyLayoutCommand(cleared, update({ color: null }), context)
    expect(again.ok && again.model).toBe(cleared)
  })

  it('keeps members through an editor rename, and ungrouping a tab in no folder writes nothing', () => {
    const context = testContext()
    const open = (path: string): LayoutCommand => ({
      type: 'openEditorTab',
      workspace: WS,
      tabId: path,
      fileId: path,
      contentType: 'editor'
    })
    const { model } = build(context, [open('/w/a.md'), open('/w/b.md'), open('/w/c.md')])
    const { model: grouped } = build(
      context,
      [{ type: 'setTabFolder', workspace: WS, tabIds: ['/w/a.md'], folder: { name: 'Docs' } }],
      model
    )
    const { model: renamed } = build(
      context,
      [
        {
          type: 'renameEditorFiles',
          workspace: WS,
          renames: [{ fileId: '/w/a.md', newFileId: '/w/z.md' }]
        }
      ],
      grouped
    )
    expect(folderOrder(renamed).folders).toEqual([['Docs', ['/w/z.md']]])
    const ungrouped = applyLayoutCommand(
      renamed,
      { type: 'setTabFolder', workspace: WS, tabIds: ['/w/b.md'], folder: null },
      context
    )
    expect(ungrouped.ok && ungrouped.model).toBe(renamed)
  })

  it('saves a view record’s tab groups as the whole save does, folders included', () => {
    const { context, model, ids } = fiveTabs()
    const { model: grouped } = build(
      context,
      [{ type: 'setTabFolder', workspace: WS, tabIds: [ids[1], ids[2]], folder: { name: 'W' } }],
      model
    )
    const loaded = asLoaded(grouped)
    const viewSaved = saveWorkspaceFieldsForViewRecord(
      [WS],
      loaded,
      new Set(['tabGroups']),
      () => false
    )
    expect(viewSaved.tabGroups?.[WS]?.[0]?.folders).toEqual([
      { id: group(grouped).folders![0]!.id, name: 'W', tabIds: [ids[1], ids[2]] }
    ])
    expect(viewSaved.tabGroups).toEqual(saveWorkspaceLayout(loaded).tabGroups)
  })

  it('drops a member the load retires, leaving no stale id in its folder', () => {
    const { context, model, ids } = fiveTabs()
    const [a, b] = ids
    const { model: grouped } = build(
      context,
      [{ type: 'setTabFolder', workspace: WS, tabIds: [a, b], folder: { name: 'W' } }],
      model
    )
    const retired = terminalTab(grouped, b)
    const root = retired.panes.root
    if (root?.type !== 'leaf') {
      throw new Error('expected a one-pane tab')
    }
    const saved: WorkspaceSessionState = JSON.parse(
      JSON.stringify(saveWorkspaceLayout(asLoaded(grouped)))
    )
    const parsed = parseWorkspaceSession({
      ...saved,
      terminalSurfaceTombstonesByPaneKey: {
        [`${retired.entityId}:${root.leafId}`]: {
          worktreeId: WS,
          parentTabId: retired.entityId,
          leafId: root.leafId,
          ptyId: 'pty-gone',
          incarnationId: 'gone',
          retiredAt: 1
        }
      }
    })
    if (!parsed.ok) {
      throw new Error(parsed.error)
    }
    const loaded = loadWorkspaceLayout(grouped.hostId, parsed.value, context).layout
    expect(loaded.workspaces[WS]!.groups[0]!.tabOrder).not.toContain(b)
    expect(loaded.workspaces[WS]!.groups[0]!.folders).toEqual([
      { id: group(grouped).folders![0]!.id, name: 'W', tabIds: [a] }
    ])
  })
})
