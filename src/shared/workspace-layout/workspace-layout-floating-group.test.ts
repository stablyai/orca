import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../execution-host/execution-host'
import { applyLayoutCommand } from './workspace-layout-commands'
import type { CommandOf } from './workspace-layout-command-types'
import { asLoaded, build, testContext, WS } from './commands/workspace-layout-command.test-fixture'
import { loadWorkspaceLayout } from './persistence/workspace-layout-load'
import { checkWorkspaceLayoutModelRules } from './invariants/workspace-layout-model-rules'
import { saveWorkspaceLayout } from './persistence/workspace-layout-save'
import type { TabGroupLayoutNode } from './tab-groups/tab-types'

const editor = (
  fileId: string,
  fields: Partial<CommandOf<'openEditorTab'>> = {}
): CommandOf<'openEditorTab'> => ({
  type: 'openEditorTab',
  workspace: WS,
  fileId,
  contentType: 'editor',
  ...fields
})

const floatingTerminal = (tabId: string, groupId: string): CommandOf<'createTerminalTab'> => ({
  type: 'createTerminalTab',
  workspace: WS,
  tabId,
  leafId: `00000000-0000-4000-8000-0000000000${tabId.padStart(2, '0')}`,
  groupId,
  split: { besideGroupId: 'g1', direction: 'right' },
  floating: true
})

function leafIds(node: TabGroupLayoutNode | undefined): string[] {
  if (!node) {
    return []
  }
  return node.type === 'leaf' ? [node.groupId] : [...leafIds(node.first), ...leafIds(node.second)]
}

function withFloatingGroup() {
  const ctx = testContext()
  const { model } = build(ctx, [
    editor('/w/a.ts', { tabId: 'a', groupId: 'g1' }),
    floatingTerminal('f1', 'g-float')
  ])
  return { ctx, model }
}

describe('the workspace floating group in the main-owned layout', () => {
  it('createTerminalTab with floating split creates the floating group as a tree leaf', () => {
    const { model } = withFloatingGroup()

    const workspace = model.workspaces[WS]!
    expect(workspace.groups.find((group) => group.id === 'g-float')).toMatchObject({
      tabOrder: ['f1'],
      floating: true
    })
    expect(leafIds(workspace.groupLayout).sort()).toEqual(['g-float', 'g1'])
    expect(checkWorkspaceLayoutModelRules([model])).toEqual([])
  })

  it('an open with no group skips the floating group', () => {
    const { ctx, model } = withFloatingGroup()
    const onlyFloating = build(ctx, [{ type: 'closeTabs', workspace: WS, tabIds: ['a'] }], model)
    expect(onlyFloating.model.workspaces[WS]!.groups.map((group) => group.id)).toEqual(['g-float'])

    const opened = build(ctx, [editor('/w/b.ts', { tabId: 'b' })], onlyFloating.model).model

    const workspace = opened.workspaces[WS]!
    const host = workspace.groups.find((group) => group.tabOrder.includes('b'))
    expect(host?.floating).toBeUndefined()
    expect(host?.id).not.toBe('g-float')
    expect(leafIds(workspace.groupLayout).sort()).toEqual([host!.id, 'g-float'].sort())
    expect(checkWorkspaceLayoutModelRules([opened])).toEqual([])
  })

  it('floating survives save and load', () => {
    const { model } = withFloatingGroup()

    let next = 0
    const reloaded = loadWorkspaceLayout(
      LOCAL_EXECUTION_HOST_ID,
      saveWorkspaceLayout(asLoaded(model)),
      {
        mintId: () => `reload-${++next}`,
        mintLeafId: () => `00000000-0000-4000-9000-${String(++next).padStart(12, '0')}`
      }
    )

    expect(
      reloaded.layout.workspaces[WS]!.groups.find((group) => group.id === 'g-float')?.floating
    ).toBe(true)
  })

  it('an ownerless terminal row restores into a main group beside a lone floating group', () => {
    const { model } = withFloatingGroup()
    const saved = saveWorkspaceLayout(asLoaded(model))
    const key = Object.keys(saved.tabGroups ?? {})[0]!
    // Only the floating group survives, as after the last main tab moved into the panel.
    saved.tabGroups![key] = saved.tabGroups![key]!.filter((group) => group.floating === true)
    saved.unifiedTabs![key] = saved.unifiedTabs![key]!.filter((tab) => tab.groupId === 'g-float')
    saved.tabGroupLayouts![key] = { type: 'leaf', groupId: 'g-float' }
    // A terminal row with no tab-bar entry, as older sessions can leave behind.
    const panelRow = saved.tabsByWorktree[key]![0]!
    saved.tabsByWorktree[key] = [
      ...saved.tabsByWorktree[key]!,
      { ...panelRow, id: 'stray', ptyId: null, title: 'Stray' }
    ]

    let next = 0
    const reloaded = loadWorkspaceLayout(LOCAL_EXECUTION_HOST_ID, saved, {
      mintId: () => `reload-${++next}`,
      mintLeafId: () => `00000000-0000-4000-9000-${String(++next).padStart(12, '0')}`
    })

    const workspace = reloaded.layout.workspaces[WS]!
    const strayGroup = workspace.groups.find((group) => group.tabOrder.includes('stray'))
    expect(strayGroup?.floating).toBeUndefined()
    expect(leafIds(workspace.groupLayout).sort()).toEqual([strayGroup!.id, 'g-float'].sort())
    expect(checkWorkspaceLayoutModelRules([reloaded.layout])).toEqual([])
  })

  it('a second floating group is refused', () => {
    const { ctx, model } = withFloatingGroup()

    expect(applyLayoutCommand(model, floatingTerminal('f2', 'g-float-2'), ctx)).toEqual({
      ok: false,
      code: 'group_exists'
    })
    const { split: _split, ...unsplit } = floatingTerminal('f3', 'g-float-3')
    expect(applyLayoutCommand(model, unsplit, ctx)).toEqual({ ok: false, code: 'invalid_params' })
  })
})
