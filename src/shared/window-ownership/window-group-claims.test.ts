import { describe, expect, it } from 'vitest'

import { LOCAL_EXECUTION_HOST_ID } from '../execution-host/execution-host'
import {
  layoutGroupsVisibility,
  seesWholeWorkspace,
  visibleLayoutGroups
} from '../workspace-layout/client-views/workspace-layout-client-visibility'
import { collectTabGroupLayoutGroupIds } from '../workspace-layout/tab-groups/tab-group-moves'
import { projectLayoutGroups } from '../workspace-layout/client-views/workspace-layout-group-projection'
import { movesAcrossGroupOwners } from '../workspace-layout/client-views/workspace-layout-cross-owner-moves'
import {
  build,
  testContext,
  WS
} from '../workspace-layout/commands/workspace-layout-command.test-fixture'
import { publishWorkspaceLayout } from '../workspace-layout/published-layout/workspace-layout-published'
import { applyLayoutCommand } from '../workspace-layout/workspace-layout-commands'
import type {
  LayoutCommand,
  LayoutContext
} from '../workspace-layout/workspace-layout-command-types'
import type { TabGroupLayoutNode } from '../workspace-layout/tab-groups/tab-types'
import type { WorkspaceLayoutModel } from '../workspace-layout/workspace-layout-model'
import '../workspace-layout/persistence/workspace-layout-save'
import {
  assignWindowClaim,
  dropClaimsForItemGone,
  pruneStaleClaimsForRows,
  releaseWindowClaims
} from './window-claim-mutations'
import { pruneRestoredWindowClaims } from './window-claim-restore'
import {
  MAIN_WINDOW_KEY,
  cloneWindowClaim,
  decodeWindowOwnershipPayload,
  encodeWindowOwnershipPayload,
  isTabWindowClaims,
  projectIdentityOf,
  workspaceIdentityOf,
  type GroupWindowClaim,
  type WindowClaim,
  type WindowClaims
} from './window-claims'
import {
  desiredGroupOwners,
  diffGroupOwners,
  joinAnchorGroupClaim,
  ownerOfGroup,
  pruneGroupClaimsForLayouts,
  workspaceShareOf,
  type LayoutGroupsByWorkspace,
  type OwnershipLevels
} from './window-group-claims'
import { landingCommand, popOutTabs, tabsPoppedOutWith } from './window-group-layout-moves'
import { EMPTY_ROOTS } from './window-ownership.test-fixture'
import { desiredOwners } from './window-owner-resolution'

const HOST = LOCAL_EXECUTION_HOST_ID
const WS_ID = workspaceIdentityOf(HOST, WS)
const VIEW = { activeWorkspace: null, activeRepoId: null } as const

const groupClaim = (
  groupId: string,
  returnTo?: GroupWindowClaim['returnTo']
): GroupWindowClaim => ({
  kind: 'group',
  hostId: HOST,
  workspaceKey: WS,
  groupId,
  ...(returnTo ? { returnTo } : {})
})
const isGroupClaim = (claim: WindowClaim): claim is GroupWindowClaim => claim.kind === 'group'
const workspaceClaim: WindowClaim = { kind: 'workspace', hostId: HOST, workspaceKey: WS }

/** Main's model, the claims table and the windows it closed: what the ownership service would hold. */
class World {
  windows: readonly WindowClaims[] = []
  closed: string[] = []
  constructor(
    public model: WorkspaceLayoutModel,
    readonly context: LayoutContext
  ) {}

  get workspace() {
    return this.model.workspaces[WS]!
  }
  layoutGroups(): LayoutGroupsByWorkspace {
    return new Map([
      [WS_ID, new Map(this.workspace.groups.map((group) => [group.id, group.tabOrder]))]
    ])
  }
  levels(): OwnershipLevels {
    return {
      workspaces: desiredOwners(this.windows, [{ id: WS, hostId: HOST }], EMPTY_ROOTS),
      groups: desiredGroupOwners(this.windows, this.layoutGroups())
    }
  }
  share(windowKey: string) {
    return workspaceShareOf(
      this.levels(),
      windowKey,
      WS_ID,
      this.workspace.groups.map((group) => group.id)
    )
  }
  /** Run a command as `windowKey` sends it, under that window's share. */
  run(windowKey: string, command: LayoutCommand) {
    const share = this.share(windowKey)
    const visibility =
      share.kind === 'groups' ? layoutGroupsVisibility(this.workspace, share.groupIds) : undefined
    const result = applyLayoutCommand(this.model, command, { ...this.context, visibility })
    if (!result.ok) {
      throw new Error(`${command.type} refused: ${result.code}`)
    }
    this.model = result.model
    return result.result
  }
  mutate(result: { windows: readonly WindowClaims[]; windowsToClose: readonly string[] }) {
    this.windows = result.windows
    this.closed.push(...result.windowsToClose)
  }
  /** §6.1: pop tabs out into a new tab window. */
  popOut(windowKey: string, tabIds: readonly string[]): string {
    const popped = popOutTabs(this.model, WS, tabIds, this.context)
    if (!popped.ok) {
      throw new Error(`pop out refused: ${popped.code}`)
    }
    this.model = popped.model
    this.mutate(
      assignWindowClaim(this.windows, windowKey, groupClaim(popped.groupId, popped.returnTo))
    )
    return popped.groupId
  }
  /** §6.2: a tab window closes; its tabs go back to the workspace's owner at that moment. */
  closeTabWindow(windowKey: string) {
    const claims = (
      this.windows.find((entry) => entry.windowKey === windowKey)?.claims ?? []
    ).filter(isGroupClaim)
    const released = releaseWindowClaims(this.windows, windowKey)
    const after: OwnershipLevels = {
      workspaces: desiredOwners(released.windows, [{ id: WS, hostId: HOST }], EMPTY_ROOTS),
      groups: desiredGroupOwners(released.windows, this.layoutGroups())
    }
    const receiver = after.workspaces.get(WS_ID) ?? MAIN_WINDOW_KEY
    const claim = claims.length === 1 ? claims[0] : undefined
    const popped = this.workspace.groups.find((group) => group.id === claim?.groupId)
    const back =
      claim?.returnTo && popped?.tabOrder.length
        ? landingCommand(
            this.workspace,
            popped.tabOrder,
            {
              draws: (id) => id !== popped.id && ownerOfGroup(after, WS_ID, id) === receiver
            },
            claim.returnTo
          )
        : null
    if (back) {
      const moved = applyLayoutCommand(this.model, back, this.context)
      if (!moved.ok) {
        throw new Error(`move back refused: ${moved.code}`)
      }
      this.model = moved.model
    }
    this.mutate(released)
  }
  /** S5 after a layout change: claims on gone or emptied groups drop. */
  prune() {
    this.mutate(pruneGroupClaimsForLayouts(this.windows, this.layoutGroups()))
  }
  windowKeys(): string[] {
    return [MAIN_WINDOW_KEY, ...this.windows.map((entry) => entry.windowKey)]
  }
  /** Each window's projection of the workspace, null when it draws none of it. */
  projections() {
    const published = publishWorkspaceLayout(this.workspace, HOST)
    return this.windowKeys().map((windowKey) => {
      const share = this.share(windowKey)
      const layout =
        share.kind === 'all'
          ? published
          : share.kind === 'groups'
            ? projectLayoutGroups(published, share.groupIds)
            : null
      return { windowKey, layout }
    })
  }
  tabsOf(windowKey: string): string[] {
    const layout = this.projections().find((entry) => entry.windowKey === windowKey)?.layout
    return layout ? layout.groups.flatMap((group) => group.tabIds) : []
  }
  /** J1 no tab lost, J2 no tab duplicated (by tab, group, editor file, browser tab), J6 tab windows hold
   * live groups of one workspace (an empty one only until its first tab). */
  assertInvariants() {
    const shown = this.projections().flatMap(({ layout }) => (layout ? [layout] : []))
    const all = <T>(pick: (layout: (typeof shown)[number]) => T[]) => shown.flatMap(pick)
    const tabs = all((layout) => layout.tabs.map((tab) => tab.id))
    expect([...tabs].sort()).toEqual(this.workspace.tabs.map((tab) => tab.id).sort())
    for (const ids of [
      tabs,
      all((layout) => layout.groups.map((group) => group.id)),
      all((layout) => layout.editorFiles.map((file) => file.filePath)),
      all((layout) => layout.browserTabs.map((tab) => tab.id))
    ]) {
      expect(new Set(ids).size).toBe(ids.length)
    }
    for (const entry of this.windows) {
      if (entry.claims[0]?.kind !== 'group') {
        continue
      }
      expect(isTabWindowClaims(entry.claims)).toBe(true)
      for (const claim of entry.claims.filter(isGroupClaim)) {
        expect(this.workspace.groups.some((group) => group.id === claim.groupId)).toBe(true)
      }
    }
    // Each window's tree is exactly its groups.
    for (const layout of shown) {
      expect([...collectTabGroupLayoutGroupIds(layout.groupLayout)].sort()).toEqual(
        layout.groupLayout ? layout.groups.map((group) => group.id).sort() : []
      )
    }
  }
  order(): string[][] {
    return this.workspace.groups.map((group) => group.tabOrder)
  }
}

function threeTabs() {
  const context = testContext()
  const { model, results } = build(context, [
    { type: 'createTerminalTab', workspace: WS },
    { type: 'createTerminalTab', workspace: WS },
    { type: 'createTerminalTab', workspace: WS }
  ])
  const [a, b, c] = results.map((result) => result.tabId!)
  const world = new World(model, context)
  return { world, a: a!, b: b!, c: c!, origin: model.workspaces[WS]!.groups[0]!.id }
}

describe('group claims: no tab lost or duplicated across windows', () => {
  it('1. pops a tab out of a three-tab strip and moves it back into its old place', () => {
    const { world, a, b, c, origin } = threeTabs()
    const popped = world.popOut('tab-1', [b])
    expect(world.tabsOf(MAIN_WINDOW_KEY)).toEqual([a, c])
    expect(world.tabsOf('tab-1')).toEqual([b])
    world.assertInvariants()
    // A group in another window is refused like an unknown one.
    expect(() =>
      world.run(MAIN_WINDOW_KEY, { type: 'createTerminalTab', workspace: WS, groupId: popped })
    ).toThrow('group_not_found')

    world.closeTabWindow('tab-1')
    expect(world.order()).toEqual([[a, b, c]])
    expect(world.workspace.groups[0]!.id).toBe(origin)
    expect(world.workspace.groupLayout?.type ?? 'leaf').toBe('leaf')
    expect(world.closed).toEqual(['tab-1'])
    world.assertInvariants()
  })

  it('2. keeps splits made in the tab window, and shows them with their ratios after a move back', () => {
    const { world, a, b, c } = threeTabs()
    const popped = world.popOut('tab-1', [b])
    const d = world.run('tab-1', {
      type: 'createTerminalTab',
      workspace: WS,
      groupId: popped
    }).tabId!
    const below = world.run('tab-1', {
      type: 'splitGroup',
      workspace: WS,
      tabId: d,
      besideGroupId: popped,
      direction: 'down'
    }).groupId!
    world.mutate(
      joinAnchorGroupClaim(
        world.windows,
        { hostId: HOST, workspaceKey: WS, groupId: popped },
        below
      )
    )
    const e = world.run('tab-1', {
      type: 'createTerminalTab',
      workspace: WS,
      groupId: below
    }).tabId!
    world.run('tab-1', {
      type: 'setGroupRatios',
      workspace: WS,
      ratios: [{ path: '', ratio: 0.3 }]
    })
    expect(world.tabsOf('tab-1').sort()).toEqual([b, d, e].sort())
    expect(world.tabsOf(MAIN_WINDOW_KEY)).toEqual([a, c])
    world.assertInvariants()
    const tree = world.workspace.groupLayout

    world.closeTabWindow('tab-1')
    expect(world.workspace.groupLayout).toEqual(tree)
    expect(world.tabsOf(MAIN_WINDOW_KEY).sort()).toEqual([a, b, c, d, e].sort())
    world.assertInvariants()
  })

  it('3. leaves the group as a split when its origin group closed meanwhile', () => {
    const { world, a, b, c } = threeTabs()
    const popped = world.popOut('tab-1', [b])
    world.run(MAIN_WINDOW_KEY, { type: 'closeTabs', workspace: WS, tabIds: [a, c] })
    expect(world.order()).toEqual([[b]])
    world.assertInvariants()

    world.closeTabWindow('tab-1')
    expect(world.workspace.groups.map((group) => group.id)).toEqual([popped])
    expect(world.tabsOf(MAIN_WINDOW_KEY)).toEqual([b])
    world.assertInvariants()
  })

  it('4. returns a tab popped out of a popped-out workspace to that workspace window', () => {
    const { world, a, b, c } = threeTabs()
    world.mutate(assignWindowClaim(world.windows, 'ws-3', workspaceClaim))
    world.popOut('tab-4', [b])
    expect(world.tabsOf('ws-3')).toEqual([a, c])
    expect(world.share(MAIN_WINDOW_KEY)).toEqual({ kind: 'none' })
    world.assertInvariants()

    world.closeTabWindow('tab-4')
    expect(world.tabsOf('ws-3')).toEqual([a, b, c])
    expect(world.share('ws-3')).toEqual({ kind: 'all' })
    world.assertInvariants()
  })

  it('5. keeps the tab window when the workspace moves back to main, then returns the tab to main', () => {
    const { world, a, b, c } = threeTabs()
    world.mutate(assignWindowClaim(world.windows, 'ws-3', workspaceClaim))
    world.popOut('tab-4', [b])
    world.mutate(releaseWindowClaims(world.windows, 'ws-3'))
    expect(world.tabsOf('tab-4')).toEqual([b])
    expect(world.tabsOf(MAIN_WINDOW_KEY)).toEqual([a, c])
    world.assertInvariants()

    world.closeTabWindow('tab-4')
    expect(world.tabsOf(MAIN_WINDOW_KEY)).toEqual([a, b, c])
    world.assertInvariants()
  })

  for (const firstClosed of ['tab-1', 'tab-2'] as const) {
    it(`6. pops a tab out of a tab window, then closes both (${firstClosed} first)`, () => {
      const { world, a, b, c } = threeTabs()
      const popped = world.popOut('tab-1', [b])
      const d = world.run('tab-1', {
        type: 'createTerminalTab',
        workspace: WS,
        groupId: popped
      }).tabId!
      world.popOut('tab-2', [d])
      expect(world.tabsOf('tab-1')).toEqual([b])
      expect(world.tabsOf('tab-2')).toEqual([d])
      world.assertInvariants()

      world.closeTabWindow(firstClosed)
      world.assertInvariants()
      world.closeTabWindow(firstClosed === 'tab-1' ? 'tab-2' : 'tab-1')
      world.assertInvariants()
      expect(world.windows).toEqual([])
      expect(world.order()).toEqual([[a, b, c, d]])
    })
  }

  it('7. gives the owner an empty share when every group is out; its new tab makes an unclaimed group', () => {
    const { world, a, b, c } = threeTabs()
    const popped = world.popOut('tab-1', [a, b, c])
    expect(world.share(MAIN_WINDOW_KEY)).toEqual({ kind: 'groups', groupIds: new Set() })
    expect(world.tabsOf(MAIN_WINDOW_KEY)).toEqual([])
    world.assertInvariants()

    // Main draws an empty root under an id main does not know.
    const created = world.run(MAIN_WINDOW_KEY, {
      type: 'createTerminalTab',
      workspace: WS,
      groupId: 'drawn-root'
    })
    expect(world.tabsOf(MAIN_WINDOW_KEY)).toEqual([created.tabId])
    expect(world.tabsOf('tab-1')).toEqual([a, b, c])
    expect(world.workspace.groupLayout).toEqual({
      type: 'split',
      direction: 'horizontal',
      first: { type: 'leaf', groupId: popped },
      second: { type: 'leaf', groupId: 'drawn-root' },
      ratio: 0.5
    })
    world.assertInvariants()
  })

  it('8. drops the claim and closes the tab window when its last tab closes, not before', () => {
    const { world, b } = threeTabs()
    const popped = world.popOut('tab-1', [b])
    const d = world.run('tab-1', {
      type: 'createTerminalTab',
      workspace: WS,
      groupId: popped
    }).tabId!
    const below = world.run('tab-1', {
      type: 'splitGroup',
      workspace: WS,
      tabId: d,
      besideGroupId: popped,
      direction: 'down'
    }).groupId!
    world.mutate(
      joinAnchorGroupClaim(
        world.windows,
        { hostId: HOST, workspaceKey: WS, groupId: popped },
        below
      )
    )

    world.run('tab-1', { type: 'closeTabs', workspace: WS, tabIds: [b] })
    world.prune()
    expect(world.closed).toEqual([])
    expect(world.windows[0]!.claims).toEqual([groupClaim(below)])
    world.assertInvariants()

    world.run('tab-1', { type: 'closeTabs', workspace: WS, tabIds: [d] })
    world.prune()
    expect(world.closed).toEqual(['tab-1'])
    expect(world.windows).toEqual([])
    world.assertInvariants()
  })

  it('9. drops group claims when the workspace is archived or deleted, or its repo removed', () => {
    const { world, b } = threeTabs()
    world.popOut('tab-1', [b])
    const windows = world.windows
    for (const result of [
      dropClaimsForItemGone(windows, { kind: 'workspace', hostId: HOST, workspaceKey: WS }),
      dropClaimsForItemGone(windows, { kind: 'project', hostId: HOST, repoId: 'repo-1' }),
      pruneStaleClaimsForRows(windows, [{ id: WS, hostId: HOST, isArchived: true }])
    ]) {
      expect(result.windows).toEqual([])
      expect(result.windowsToClose).toEqual(['tab-1'])
    }
    expect(
      dropClaimsForItemGone(windows, { kind: 'project', hostId: HOST, repoId: 'repo-2' }).windows
    ).toEqual(windows)
  })

  it('10. translates a ratio drag in either window to the one split that window draws', () => {
    const { world, b, c, origin } = threeTabs()
    void world.run(MAIN_WINDOW_KEY, {
      type: 'splitGroup',
      workspace: WS,
      tabId: c,
      besideGroupId: origin,
      direction: 'right'
    }).groupId!
    const popped = world.popOut('tab-1', [b])
    const d = world.run('tab-1', {
      type: 'createTerminalTab',
      workspace: WS,
      groupId: popped
    }).tabId!
    const below = world.run('tab-1', {
      type: 'splitGroup',
      workspace: WS,
      tabId: d,
      besideGroupId: popped,
      direction: 'down'
    }).groupId!
    world.mutate(
      joinAnchorGroupClaim(
        world.windows,
        { hostId: HOST, workspaceKey: WS, groupId: popped },
        below
      )
    )
    // Shared tree: [[origin | [popped / below]] | other]; main draws origin | other, tab-1 popped / below.
    const ratios = (): Record<string, number> => {
      const found: Record<string, number> = {}
      const walk = (node: TabGroupLayoutNode | undefined, path: string) => {
        if (node?.type === 'split') {
          found[path || 'root'] = node.ratio ?? 0.5
          walk(node.first, path ? `${path}.first` : 'first')
          walk(node.second, path ? `${path}.second` : 'second')
        }
      }
      walk(world.workspace.groupLayout, '')
      return found
    }
    expect(world.tabsOf(MAIN_WINDOW_KEY).length).toBe(2)
    expect(ratios()).toEqual({ root: 0.5, first: 0.5, 'first.second': 0.5 })

    world.run('tab-1', {
      type: 'setGroupRatios',
      workspace: WS,
      ratios: [{ path: '', ratio: 0.3 }]
    })
    expect(ratios()).toEqual({ root: 0.5, first: 0.5, 'first.second': 0.3 })

    world.run(MAIN_WINDOW_KEY, {
      type: 'setGroupRatios',
      workspace: WS,
      ratios: [{ path: '', ratio: 0.8 }]
    })
    expect(ratios()).toEqual({ root: 0.8, first: 0.5, 'first.second': 0.3 })
    world.assertInvariants()
  })

  it('11. restores a tab window after workspace windows, and prunes claims on gone groups', () => {
    const { world, b } = threeTabs()
    const popped = world.popOut('tab-1', [b])
    const payload = (claims: WindowClaim[]) =>
      encodeWindowOwnershipPayload({ v: 1, claims, view: VIEW })
    const restored = pruneRestoredWindowClaims(
      [
        {
          windowKey: 'tab-1',
          kind: 'tab',
          payload: payload([groupClaim(popped), groupClaim('gone')])
        },
        {
          windowKey: 'ws-3',
          kind: 'workspace',
          payload: payload([{ ...workspaceClaim, workspaceKey: 'repo-1::/w/b' }])
        },
        { windowKey: 'tab-2', kind: 'tab', payload: payload([workspaceClaim]) }
      ],
      {
        registeredProjects: new Set([projectIdentityOf(HOST, 'repo-1')]),
        existingFolderWorkspaces: new Set()
      }
    )
    expect(restored.restorable.map((record) => [record.windowKey, record.kind])).toEqual([
      ['ws-3', 'workspace'],
      ['tab-1', 'tab']
    ])
    expect(restored.prunedWindowKeys).toEqual(['tab-2'])

    // Once the layout is read, the claim on a group that is gone drops; the window lives on.
    const pruned = pruneGroupClaimsForLayouts(restored.windowClaims, world.layoutGroups())
    expect(pruned.windows.find((entry) => entry.windowKey === 'tab-1')?.claims).toEqual([
      groupClaim(popped)
    ])
    expect(pruned.windowsToClose).toEqual([])

    // A payload mixing a group claim with another kind, or spanning workspaces, is never restorable.
    expect(decodeWindowOwnershipPayload(payload([groupClaim(popped), workspaceClaim]))).toBeNull()
    expect(
      decodeWindowOwnershipPayload(
        payload([groupClaim(popped), { ...groupClaim('g2'), workspaceKey: 'repo-1::/w/b' }])
      )
    ).toBeNull()
  })

  it('12. pops out every tab on the same file together, folding one of the same kind', () => {
    const context = testContext()
    const file = { filePath: '/w/a.ts', relativePath: 'a.ts', language: 'typescript' }
    const { model, results } = build(context, [
      { type: 'createTerminalTab', workspace: WS },
      { type: 'openEditorTab', workspace: WS, fileId: file.filePath, contentType: 'editor', file },
      { type: 'createTerminalTab', workspace: WS },
      {
        type: 'openBrowserTab',
        workspace: WS,
        tabId: 'tab-browser',
        browserTabId: 'browser-1',
        pageId: 'page-1'
      }
    ])
    const [t1, editor, t2, browser] = results.map((result) => result.tabId!)
    const world = new World(model, context)
    const second = world.run(MAIN_WINDOW_KEY, {
      type: 'splitGroup',
      workspace: WS,
      tabId: t2!,
      besideGroupId: world.workspace.groups[0]!.id,
      direction: 'right'
    }).groupId!
    const open = (contentType: 'editor' | 'diff') =>
      world.run(MAIN_WINDOW_KEY, {
        type: 'openEditorTab',
        workspace: WS,
        groupId: second,
        fileId: file.filePath,
        contentType,
        file
      }).tabId!
    const diff = open('diff')
    const editorCopy = open('editor')
    const tabs = tabsPoppedOutWith(world.workspace, editor!)
    expect(tabs).toEqual([editor, diff, editorCopy])

    world.popOut('tab-1', tabs)
    expect(world.tabsOf('tab-1')).toEqual([editor, diff])
    expect(world.tabsOf(MAIN_WINDOW_KEY)).toEqual([t1, browser, t2])
    expect(world.workspace.tabs.some((tab) => tab.id === editorCopy)).toBe(false)
    const projected = world.projections()
    expect(projected.map(({ layout }) => layout?.browserTabs.map((tab) => tab.id))).toEqual([
      ['browser-1'],
      []
    ])
    world.assertInvariants()
  })

  it('S6: every tab-moving command between groups of different windows is a cross-owner move', () => {
    const { world, a, b } = threeTabs()
    const popped = world.popOut('tab-1', [b])
    const origin = world.workspace.groups.find((group) => group.id !== popped)!.id
    const levels = world.levels()
    const owner = (workspace: string, groupId: string) =>
      workspace === WS ? ownerOfGroup(levels, WS_ID, groupId) : 'ws-other'
    const crosses = (command: LayoutCommand) => movesAcrossGroupOwners(world.model, command, owner)
    const move = (tabId: string, toGroupId: string): LayoutCommand => ({
      type: 'moveTab',
      workspace: WS,
      tabId,
      toGroupId,
      index: 0
    })
    expect(crosses(move(a, popped))).toBe(true)
    expect(crosses(move(b, origin))).toBe(true)
    expect(crosses(move(a, origin))).toBe(false)
    const moves = (toGroupId: string): LayoutCommand => ({
      type: 'moveTabs',
      workspace: WS,
      toGroupId,
      moves: [{ tabId: a, index: 0 }]
    })
    expect([crosses(moves(popped)), crosses(moves(origin))]).toEqual([true, false])
    const leafA = world.workspace.tabs.find((tab) => tab.id === a)
    const paneToNewTab = (groupId: string): LayoutCommand => ({
      type: 'movePaneToNewTab',
      workspace: WS,
      tabId: a,
      leafId:
        leafA?.kind === 'terminal' && leafA.panes.root?.type === 'leaf'
          ? leafA.panes.root.leafId
          : 'leaf',
      groupId
    })
    expect([crosses(paneToNewTab(popped)), crosses(paneToNewTab(origin))]).toEqual([true, false])
    const split = (besideGroupId: string): LayoutCommand => ({
      type: 'splitGroup',
      workspace: WS,
      tabId: a,
      besideGroupId,
      direction: 'right'
    })
    expect([crosses(split(popped)), crosses(split(origin))]).toEqual([true, false])
    expect(
      crosses({
        type: 'moveTabToWorkspace',
        workspace: WS,
        toWorkspace: 'repo-1::/w/b',
        tabs: [{ tabId: a, newTabId: 'moved', newEntityId: '/w/b/a.ts' }],
        groupId: 'g-b'
      })
    ).toBe(true)
  })

  it('refuses a split or empty group beside a group in another window, so no tab crosses unseen', () => {
    const { world, a, b } = threeTabs()
    const popped = world.popOut('tab-1', [b])
    expect(() =>
      world.run(MAIN_WINDOW_KEY, {
        type: 'splitGroup',
        workspace: WS,
        tabId: a,
        besideGroupId: popped,
        direction: 'right'
      })
    ).toThrow('group_not_found')
    expect(() =>
      world.run(MAIN_WINDOW_KEY, {
        type: 'createEmptyGroup',
        workspace: WS,
        groupId: 'chooser',
        split: { besideGroupId: popped, direction: 'down' }
      })
    ).toThrow('group_not_found')
    expect(world.tabsOf('tab-1')).toEqual([b])
    world.assertInvariants()
  })

  it('keeps an empty group made in a tab window there, hidden from the owner even with no tab in it', () => {
    const { world, a, b, c, origin } = threeTabs()
    const popped = world.popOut('tab-1', [b])
    world.run('tab-1', {
      type: 'createEmptyGroup',
      workspace: WS,
      groupId: 'chooser',
      split: { besideGroupId: popped, direction: 'down' }
    })
    world.mutate(
      joinAnchorGroupClaim(
        world.windows,
        { hostId: HOST, workspaceKey: WS, groupId: popped },
        'chooser'
      )
    )
    world.prune()
    expect(world.share('tab-1')).toEqual({ kind: 'groups', groupIds: new Set([popped, 'chooser']) })
    expect(world.share(MAIN_WINDOW_KEY)).toEqual({ kind: 'groups', groupIds: new Set([origin]) })
    const mainSees = layoutGroupsVisibility(world.workspace, new Set([origin]))
    expect(visibleLayoutGroups(world.workspace, mainSees).map((group) => group.id)).toEqual([
      origin
    ])
    expect(() =>
      world.run(MAIN_WINDOW_KEY, { type: 'createTerminalTab', workspace: WS, groupId: 'chooser' })
    ).toThrow('group_not_found')
    world.assertInvariants()

    // Every tab visible is not the whole workspace while a group is hidden.
    const allTabs = layoutGroupsVisibility(world.workspace, new Set([origin, popped]))
    expect(world.workspace.tabs.every(allTabs.tab)).toBe(true)
    expect(seesWholeWorkspace(world.workspace, allTabs)).toBe(false)
    expect([a, c]).toEqual(world.tabsOf(MAIN_WINDOW_KEY))
  })

  it('refuses a move from a window that sees no group of the workspace', () => {
    const { world, a, b, c } = threeTabs()
    world.popOut('tab-1', [a, b, c])
    expect(() =>
      world.run(MAIN_WINDOW_KEY, {
        type: 'moveTab',
        workspace: WS,
        tabId: a,
        toGroupId: 'drawn-root',
        index: 0
      })
    ).toThrow('group_not_found')
    expect(world.tabsOf('tab-1')).toEqual([a, b, c])
  })
})

describe('group claim codec', () => {
  const split = {
    activeGroupId: 'g1',
    activeTabId: 't1',
    activeTabType: 'editor',
    activeFileId: '/w/a.ts',
    activeBrowserTabId: null
  } as const

  it('round-trips returnTo and view.split, and rejects malformed ones', () => {
    const payload = {
      v: 1,
      claims: [
        groupClaim('g1', { groupId: 'g0', beforeTabId: 't2' }),
        groupClaim('g2', { groupId: 'g0', beforeTabId: null })
      ],
      view: { ...VIEW, split }
    } as const
    const encoded: unknown = JSON.parse(JSON.stringify(encodeWindowOwnershipPayload(payload)))
    expect(decodeWindowOwnershipPayload(encoded)).toEqual(payload)
    expect(cloneWindowClaim(payload.claims[0])).toEqual(payload.claims[0])

    const raw = (claim: unknown, view: unknown = VIEW) => ({ v: 1, claims: [claim], view })
    for (const bad of [
      raw({ ...groupClaim('g1'), returnTo: { groupId: '', beforeTabId: null } }),
      raw({ ...groupClaim('g1'), returnTo: { groupId: 'g0', beforeTabId: '' } }),
      raw({ ...groupClaim('g1'), returnTo: { groupId: 'g0' } }),
      raw(groupClaim('g1'), { ...VIEW, split: { ...split, activeTabType: 'git-graph' } }),
      raw(groupClaim('g1'), { ...VIEW, split: { ...split, activeTabId: undefined } }),
      raw(groupClaim('g1'), { ...VIEW, split: { ...split, activeFileId: '' } })
    ]) {
      expect(decodeWindowOwnershipPayload(bad)).toBeNull()
    }
  })
})

describe('diffGroupOwners', () => {
  const levels = (
    workspaceOwner: string | null,
    groups: Record<string, string>
  ): OwnershipLevels => ({
    workspaces: new Map(workspaceOwner ? [[WS_ID, workspaceOwner]] : []),
    groups: new Map(Object.keys(groups).length ? [[WS_ID, new Map(Object.entries(groups))]] : [])
  })

  it('moves a dropped claim to the workspace owner at that moment, in one batch per window pair', () => {
    const diff = diffGroupOwners(
      levels('ws-3', { g1: 'tab-4', g2: 'tab-4' }),
      levels(null, { g2: 'tab-5' })
    )
    expect(diff.changes).toEqual([
      { workspace: WS_ID, groupId: 'g1', fromWindowKey: 'tab-4', toWindowKey: MAIN_WINDOW_KEY },
      { workspace: WS_ID, groupId: 'g2', fromWindowKey: 'tab-4', toWindowKey: 'tab-5' }
    ])
    expect(diff.batches).toEqual([
      {
        fromWindowKey: 'tab-4',
        toWindowKey: MAIN_WINDOW_KEY,
        groups: [{ workspace: WS_ID, groupId: 'g1' }]
      },
      {
        fromWindowKey: 'tab-4',
        toWindowKey: 'tab-5',
        groups: [{ workspace: WS_ID, groupId: 'g2' }]
      }
    ])
  })

  it('yields nothing for a claim that stays while its workspace moves, and claims a new group', () => {
    expect(
      diffGroupOwners(levels('ws-3', { g1: 'tab-4' }), levels(null, { g1: 'tab-4' })).changes
    ).toEqual([])
    expect(diffGroupOwners(levels('ws-3', {}), levels('ws-3', { g1: 'tab-4' })).changes).toEqual([
      { workspace: WS_ID, groupId: 'g1', fromWindowKey: 'ws-3', toWindowKey: 'tab-4' }
    ])
  })
})
