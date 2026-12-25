import { describe, expect, it } from 'vitest'
import {
  getBotHiddenWorktreeIdentities,
  getBotWorkerWorktrees,
  type BotOwnerMatchTarget
} from './bot-homes'
import { buildBotSidebarTree } from '../sidebar/bot-sidebar-tree'
import type { BotChatTreeChat } from '../bot-chat-tree'
import type { FolderWorkspace } from '../../folder-workspaces/folder-workspace-types'
import {
  getFolderWorkspaceHostIdentity,
  getFolderWorkspaceWorktree
} from '../../folder-workspaces/folder-workspace-worktree'
import { getWorktreeHostIdentity } from '../../worktree/host-qualified-identity'
import type { Worktree, WorkspaceBotOwner } from '../../worktree/types'
import {
  withoutBotListedFolderWorkspaces,
  withoutBotListedWorktrees
} from '../../sidebar-list/selection/visible-worktrees'
import { planSidebarFeedRows } from '../../sidebar-list/feed/plan-sidebar-feed-rows'
import type { SidebarFeedView } from '../../sidebar-list/feed/sidebar-feed-rows'
import type { SidebarFeedDomains } from '../../sidebar-list/feed/sidebar-feed-domains'
import type { SidebarFeedIndex } from '../../sidebar-list/feed/sidebar-feed-index'
import { NO_WORKSPACE_ROW_FILTERS } from '../../workspace-view/workspace-row-filters'
import { LOCAL_EXECUTION_HOST_ID } from '../../execution-host/execution-host'
import type { Repo } from '../../repository/repo-types'
import {
  buildBotWorkerOwners,
  resolveSidebarRevealTarget,
  type SidebarRevealOwner
} from '../../sidebar-list/sidebar-reveal-target'

const INST = 'inst-alpha'
const NOVA_ID = 'agent-nova'
const ORION_ID = 'agent-orion'

function makeFolder(id: string, botOwner?: WorkspaceBotOwner): FolderWorkspace {
  return {
    id,
    projectGroupId: 'pg-1',
    name: id,
    folderPath: `/folders/${id}`,
    connectionId: null,
    executionHostId: 'local',
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 100,
    createdAt: 100,
    updatedAt: 100,
    ...(botOwner ? { botOwner } : {})
  }
}

function makeWorktree(id: string, extra: Partial<Worktree> = {}): Worktree {
  return {
    id,
    repoId: 'repo-1',
    hostId: 'local',
    path: id.split('::')[1] ?? `/work/${id}`,
    head: 'abc',
    branch: 'refs/heads/feat',
    isBare: false,
    isMainWorktree: false,
    displayName: id,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 100,
    ...extra
  }
}

function collectListedIdentities(tree: ReturnType<typeof getBotWorkerWorktrees>): string[] {
  const seen: string[] = []
  const onPath = new Set<string>()
  const visit = (row: Worktree): void => {
    const identity = getWorktreeHostIdentity(row)
    if (onPath.has(identity)) {
      return
    }
    seen.push(identity)
    onPath.add(identity)
    for (const child of tree.lineageChildrenByParentIdentity.get(identity) ?? []) {
      visit(child)
    }
    onPath.delete(identity)
  }
  for (const root of tree.childWorktrees) {
    visit(root)
  }
  return seen
}

describe('getBotWorkerWorktrees and sidebar parity (STA-24056)', () => {
  it('lists every stamped case once in Bots, hides it from Projects, and resolves Reveal with exact ancestors', () => {
    const homeNova = makeFolder('fw-nova-home')
    const novaCreated: WorkspaceBotOwner = {
      installationId: INST,
      botId: NOVA_ID,
      how: 'created'
    }
    const novaHanded: WorkspaceBotOwner = {
      installationId: INST,
      botId: NOVA_ID,
      how: 'handed-over'
    }
    const novaOwner: BotOwnerMatchTarget = {
      botId: NOVA_ID,
      hostId: 'local',
      installationId: INST
    }

    const homeChild = makeWorktree('repo-1::/work/home-child', { botOwner: novaCreated })
    const homeGrandchild = makeWorktree('repo-1::/work/home-grandchild', { botOwner: novaCreated })
    const localTop = makeWorktree('repo-1::/work/local-new-top-level', { botOwner: novaCreated })
    const localTopChild = makeWorktree('repo-1::/work/local-top-child', { botOwner: novaCreated })
    const localTopUnstampedChild = makeWorktree('repo-1::/work/local-top-unstamped-child')
    const pairedTop = makeWorktree('repo-srv::/srv/paired-new-top-level', {
      repoId: 'repo-srv',
      hostId: 'runtime:env-srv',
      botOwner: novaCreated
    })
    const folderRepoCreate = makeWorktree('folder-repo::/work/folder-repo-create', {
      repoId: 'folder-repo',
      botOwner: novaCreated
    })
    const archivedMid = makeWorktree('repo-1::/work/archived-mid', {
      botOwner: novaCreated,
      isArchived: true
    })
    const archivedDescendant = makeWorktree('repo-1::/work/archived-descendant', {
      botOwner: novaCreated
    })
    const detachedHandedWorktree = makeWorktree('repo-1::/work/detached-handed', {
      botOwner: novaHanded
    })
    const detachedHandedFolder = makeFolder('fw-detached-handed', novaHanded)
    const detachedHandedFolderRow = getFolderWorkspaceWorktree(detachedHandedFolder)
    const humanWorktree = makeWorktree('repo-1::/work/human-own')
    const humanFolder = makeFolder('fw-human-own')

    const childrenByParent = new Map<string, readonly Worktree[]>([
      [getFolderWorkspaceHostIdentity(homeNova), [homeChild, archivedMid]],
      [getWorktreeHostIdentity(homeChild), [homeGrandchild]],
      [getWorktreeHostIdentity(localTop), [localTopChild, localTopUnstampedChild]],
      [getWorktreeHostIdentity(archivedMid), [archivedDescendant]]
    ])
    const allWorktrees = [
      homeChild,
      homeGrandchild,
      localTop,
      localTopChild,
      localTopUnstampedChild,
      pairedTop,
      folderRepoCreate,
      archivedMid,
      archivedDescendant,
      detachedHandedWorktree,
      humanWorktree
    ]
    const allRows = [...allWorktrees, detachedHandedFolderRow]

    const hidden = getBotHiddenWorktreeIdentities([homeNova], childrenByParent, {
      rows: allRows,
      owners: [novaOwner]
    })
    expect(withoutBotListedWorktrees(allWorktrees, hidden).map((w) => w.id)).toEqual([
      archivedMid.id,
      humanWorktree.id
    ])
    expect(
      withoutBotListedFolderWorkspaces([detachedHandedFolder, humanFolder], hidden).map((f) => f.id)
    ).toEqual([humanFolder.id])

    const tree = getBotWorkerWorktrees(homeNova, childrenByParent, {
      rows: allRows,
      owner: novaOwner
    })

    // Root lines: homeChild + every top-level/detached/lifted stamped root, with no duplicates.
    expect(new Set(tree.childWorktrees.map((w) => w.id))).toEqual(
      new Set([
        homeChild.id,
        localTop.id,
        pairedTop.id,
        folderRepoCreate.id,
        archivedDescendant.id,
        detachedHandedWorktree.id,
        detachedHandedFolderRow.id
      ])
    )
    expect(tree.childWorktrees).toHaveLength(7)

    // Nested children stay under their parent (never duplicated as roots).
    expect(
      tree.lineageChildrenByParentIdentity.get(getWorktreeHostIdentity(homeChild))?.map((w) => w.id)
    ).toEqual([homeGrandchild.id])
    expect(
      new Set(
        tree.lineageChildrenByParentIdentity
          .get(getWorktreeHostIdentity(localTop))
          ?.map((w) => w.id)
      )
    ).toEqual(new Set([localTopChild.id, localTopUnstampedChild.id]))

    // Every hidden non-archived row appears in Bots exactly once.
    const listedIdentities = collectListedIdentities(tree)
    expect(listedIdentities).toHaveLength(10)
    expect(new Set(listedIdentities)).toEqual(hidden)

    // BotSidebarTree renders every root under its dispatched chat or Home Chat.
    const homeChat: BotChatTreeChat = {
      chatId: 'chat-home',
      origin: 'home',
      title: 'Home Chat',
      live: 'idle',
      lastActiveAt: 100,
      unread: false,
      closed: false,
      running: [],
      runningTotal: 0,
      finished: [],
      finishedTotal: 0,
      failedTotal: 0
    }
    const sidebarTree = buildBotSidebarTree({
      chats: [homeChat],
      workspaces: tree.childWorktrees,
      workspaceChats: {},
      foldOf: () => 'open',
      stepsOf: () => 2,
      activeLineId: null
    })
    expect(sidebarTree.chats[0]?.lines.map((w) => w.id)).toEqual(
      tree.childWorktrees.map((w) => w.id)
    )

    // Reveal targets an existing rendered row and preserves exact ancestor chains.
    const revealOwner: SidebarRevealOwner = {
      kind: 'bot',
      entryKey: `local/${NOVA_ID}`,
      home: homeNova,
      botId: NOVA_ID,
      hostId: 'local',
      installationId: INST,
      hidden: false,
      hostDown: false
    }
    const workerOwners = buildBotWorkerOwners([revealOwner], childrenByParent, allRows)
    const renderedSet = new Set(listedIdentities)
    for (const row of [
      homeChild,
      homeGrandchild,
      localTop,
      localTopChild,
      localTopUnstampedChild,
      pairedTop,
      folderRepoCreate,
      archivedDescendant,
      detachedHandedWorktree,
      detachedHandedFolderRow
    ]) {
      const target = resolveSidebarRevealTarget({
        botsEnabled: true,
        hideBotCreatedWorkspaces: true,
        owners: [revealOwner],
        workerOwners,
        activeView: 'terminal',
        activeWorkspaceId: row.id,
        activeHostId: row.hostId ?? 'local',
        frontTab: null,
        activeIsArchived: false
      })
      expect(target.section).toBe('bots')
      if (target.section === 'bots') {
        expect(renderedSet.has(target.worker!.identity)).toBe(true)
      }
    }
    expect(workerOwners.get(getWorktreeHostIdentity(localTopChild))).toEqual({
      entryKey: `local/${NOVA_ID}`,
      ancestors: [{ id: localTop.id, hostId: 'local' }]
    })
    expect(workerOwners.get(getWorktreeHostIdentity(localTopUnstampedChild))).toEqual({
      entryKey: `local/${NOVA_ID}`,
      ancestors: [{ id: localTop.id, hostId: 'local' }]
    })
    expect(workerOwners.get(getWorktreeHostIdentity(homeGrandchild))).toEqual({
      entryKey: `local/${NOVA_ID}`,
      ancestors: [{ id: homeChild.id, hostId: 'local' }]
    })
    expect(workerOwners.has(getWorktreeHostIdentity(humanWorktree))).toBe(false)
  })

  it('keeps unstamped legacy lineage, cross-agent boundaries, and stamped cycles well-formed', () => {
    const homeNova = makeFolder('fw-nova-home')
    const homeOrion = makeFolder('fw-orion-home')
    const novaOwner: BotOwnerMatchTarget = {
      botId: NOVA_ID,
      hostId: 'local',
      installationId: INST
    }
    const orionOwner: BotOwnerMatchTarget = {
      botId: ORION_ID,
      hostId: 'local',
      installationId: INST
    }

    const legacyChild = makeWorktree('repo-1::/work/legacy-child')
    const legacyGrand = makeWorktree('repo-1::/work/legacy-grand')
    const handedToOrion = makeWorktree('repo-1::/work/handed-to-orion', {
      botOwner: { installationId: INST, botId: ORION_ID, how: 'handed-over' }
    })
    const deletedAgentRow = makeWorktree('repo-1::/work/deleted-agent', {
      botOwner: { installationId: INST, botId: 'agent-deleted', how: 'created' }
    })
    const deletedAgentChild = makeWorktree('repo-1::/work/deleted-agent-child')
    const cycleA = makeWorktree('repo-1::/work/cycle-a', {
      botOwner: { installationId: INST, botId: NOVA_ID, how: 'created' }
    })
    const cycleB = makeWorktree('repo-1::/work/cycle-b', {
      botOwner: { installationId: INST, botId: NOVA_ID, how: 'created' }
    })

    const childrenByParent = new Map<string, readonly Worktree[]>([
      [getFolderWorkspaceHostIdentity(homeNova), [legacyChild, handedToOrion, deletedAgentRow]],
      [getWorktreeHostIdentity(legacyChild), [legacyGrand]],
      [getWorktreeHostIdentity(deletedAgentRow), [deletedAgentChild]],
      [getWorktreeHostIdentity(cycleA), [cycleB]],
      [getWorktreeHostIdentity(cycleB), [cycleA]]
    ])
    const rows = [
      legacyChild,
      legacyGrand,
      handedToOrion,
      deletedAgentRow,
      deletedAgentChild,
      cycleA,
      cycleB
    ]

    const novaTree = getBotWorkerWorktrees(homeNova, childrenByParent, {
      rows,
      owner: novaOwner
    })
    // Legacy unstamped lineage stays intact; another/deleted agent's stamp stops Nova's walk; cycle lists both once.
    expect(new Set(novaTree.childWorktrees.map((w) => w.id))).toEqual(
      new Set([legacyChild.id, cycleA.id])
    )
    expect(collectListedIdentities(novaTree)).toHaveLength(4)
    expect(new Set(collectListedIdentities(novaTree))).toEqual(
      new Set([
        getWorktreeHostIdentity(legacyChild),
        getWorktreeHostIdentity(legacyGrand),
        getWorktreeHostIdentity(cycleA),
        getWorktreeHostIdentity(cycleB)
      ])
    )

    // Orion claims handedToOrion once, even though its legacy lineage edge still points to homeNova.
    const orionTree = getBotWorkerWorktrees(homeOrion, childrenByParent, {
      rows,
      owner: orionOwner
    })
    expect(orionTree.childWorktrees.map((w) => w.id)).toEqual([handedToOrion.id])

    // Without stamped input, legacy lineage-only fallback still lists direct home children.
    const fallbackTree = getBotWorkerWorktrees(homeNova, childrenByParent)
    expect(fallbackTree.childWorktrees.map((w) => w.id)).toEqual([
      deletedAgentRow.id,
      handedToOrion.id,
      legacyChild.id
    ])
  })

  it('lists explicit top-level stamped rows and their children under the agent, hides them from Projects when Hide is on, and shows them in both when Hide is off', () => {
    const homeNova = makeFolder('fw-nova-home')
    const novaOwner: BotOwnerMatchTarget = {
      botId: NOVA_ID,
      hostId: 'local',
      installationId: INST
    }
    const oldStamp: WorkspaceBotOwner = { installationId: INST, botId: NOVA_ID, how: 'created' }
    const topLevelStamp: WorkspaceBotOwner = { ...oldStamp, placement: 'top-level' }

    const explicitTop = makeWorktree('repo-1::/work/explicit-top', { botOwner: topLevelStamp })
    const explicitTopChild = makeWorktree('repo-1::/work/explicit-top-child', {
      botOwner: topLevelStamp
    })
    const explicitTopUnstampedChild = makeWorktree('repo-1::/work/explicit-top-unstamped-child')
    const pairedExplicitTop = makeWorktree('repo-srv::/srv/paired-explicit-top', {
      repoId: 'repo-srv',
      hostId: 'runtime:env-srv',
      botOwner: topLevelStamp
    })
    const explicitTopFolder = makeFolder('fw-explicit-top', topLevelStamp)
    const explicitTopFolderRow = getFolderWorkspaceWorktree(explicitTopFolder)
    const oldStampedTop = makeWorktree('repo-1::/work/old-stamped-top', { botOwner: oldStamp })
    const childUnderHome = makeWorktree('repo-1::/work/home-child', { botOwner: oldStamp })
    const normalRow = makeWorktree('repo-1::/work/normal-row')
    const releasedTop = makeWorktree('repo-1::/work/released-top', {
      botOwner: { ...topLevelStamp, released: true }
    })
    const normalFolder = makeFolder('fw-normal')

    const childrenByParent = new Map<string, readonly Worktree[]>([
      [getFolderWorkspaceHostIdentity(homeNova), [childUnderHome]],
      [getWorktreeHostIdentity(explicitTop), [explicitTopChild, explicitTopUnstampedChild]]
    ])
    const allWorktrees = [
      explicitTop,
      explicitTopChild,
      explicitTopUnstampedChild,
      pairedExplicitTop,
      oldStampedTop,
      childUnderHome,
      normalRow,
      releasedTop
    ]
    const allRows = [...allWorktrees, explicitTopFolderRow]

    const hidden = getBotHiddenWorktreeIdentities([homeNova], childrenByParent, {
      rows: allRows,
      owners: [novaOwner]
    })
    expect(withoutBotListedWorktrees(allWorktrees, hidden).map((w) => w.id)).toEqual([
      normalRow.id,
      releasedTop.id
    ])
    expect(
      withoutBotListedFolderWorkspaces([explicitTopFolder, normalFolder], hidden).map((f) => f.id)
    ).toEqual([normalFolder.id])

    const tree = getBotWorkerWorktrees(homeNova, childrenByParent, {
      rows: allRows,
      owner: novaOwner
    })
    expect(new Set(tree.childWorktrees.map((w) => w.id))).toEqual(
      new Set([
        childUnderHome.id,
        oldStampedTop.id,
        explicitTop.id,
        pairedExplicitTop.id,
        explicitTopFolderRow.id
      ])
    )
    expect(
      tree.lineageChildrenByParentIdentity
        .get(getWorktreeHostIdentity(explicitTop))
        ?.map((w) => w.id)
    ).toEqual([explicitTopChild.id, explicitTopUnstampedChild.id])
    expect(collectListedIdentities(tree)).not.toContain(getWorktreeHostIdentity(normalRow))
    expect(collectListedIdentities(tree)).not.toContain(getWorktreeHostIdentity(releasedTop))

    const revealOwner: SidebarRevealOwner = {
      kind: 'bot',
      entryKey: `local/${NOVA_ID}`,
      home: homeNova,
      botId: NOVA_ID,
      hostId: 'local',
      installationId: INST,
      hidden: false,
      hostDown: false
    }
    const workerOwners = buildBotWorkerOwners([revealOwner], childrenByParent, allRows)
    for (const agentRow of [
      explicitTop,
      explicitTopChild,
      explicitTopUnstampedChild,
      pairedExplicitTop,
      explicitTopFolderRow,
      oldStampedTop,
      childUnderHome
    ]) {
      const target = resolveSidebarRevealTarget({
        botsEnabled: true,
        hideBotCreatedWorkspaces: true,
        owners: [revealOwner],
        workerOwners,
        activeView: 'terminal',
        activeWorkspaceId: agentRow.id,
        activeHostId: agentRow.hostId ?? 'local',
        frontTab: null,
        activeIsArchived: false
      })
      expect(target.section).toBe('bots')
      if (
        target.section === 'bots' &&
        (agentRow === explicitTopChild || agentRow === explicitTopUnstampedChild)
      ) {
        expect(target.worker?.ancestors).toEqual([
          { id: explicitTop.id, hostId: explicitTop.hostId }
        ])
      }
      const targetHideOff = resolveSidebarRevealTarget({
        botsEnabled: true,
        hideBotCreatedWorkspaces: false,
        owners: [revealOwner],
        workerOwners,
        activeView: 'terminal',
        activeWorkspaceId: agentRow.id,
        activeHostId: agentRow.hostId ?? 'local',
        frontTab: null,
        activeIsArchived: false
      })
      expect(targetHideOff.section).toBe('projects')
    }
    for (const projectRow of [normalRow, releasedTop]) {
      const target = resolveSidebarRevealTarget({
        botsEnabled: true,
        hideBotCreatedWorkspaces: true,
        owners: [revealOwner],
        workerOwners,
        activeView: 'terminal',
        activeWorkspaceId: projectRow.id,
        activeHostId: projectRow.hostId ?? 'local',
        frontTab: null,
        activeIsArchived: false
      })
      expect(target.section).toBe('projects')
    }

    const repo1: Repo = {
      id: 'repo-1',
      displayName: 'Repo One',
      path: '/repos/repo-1',
      badgeColor: '#666666',
      addedAt: 1,
      connectionId: null,
      executionHostId: LOCAL_EXECUTION_HOST_ID
    }
    const feedWorktrees = [explicitTop, explicitTopChild, oldStampedTop, childUnderHome, normalRow]
    const feedHidden = getBotHiddenWorktreeIdentities([homeNova], childrenByParent, {
      rows: feedWorktrees,
      owners: [novaOwner]
    })
    const feedDomains: SidebarFeedDomains = {
      workspaces: new Map(),
      activity: new Map(),
      review: new Map(),
      creations: new Map(),
      pairedServerHosts: new Map(),
      pairedServerRows: new Map(),
      repoIcons: new Map(),
      desktop: null,
      projectCatalog: null,
      retention: null
    }
    const feedIndex: SidebarFeedIndex = {
      workspaces: [],
      worktrees: feedWorktrees,
      folderWorkspaces: [],
      repoMap: new Map([[repo1.id, repo1]]),
      repoOf: (w) => (w.repoId === repo1.id ? repo1 : undefined),
      lineageParentIdentities: new Map([
        [getWorktreeHostIdentity(explicitTopChild), getWorktreeHostIdentity(explicitTop)]
      ])
    }
    const feedView: SidebarFeedView = {
      groupBy: 'repo',
      sortBy: 'name',
      projectOrderBy: 'manual',
      collapsedGroups: new Set<string>(),
      filters: NO_WORKSPACE_ROW_FILTERS,
      workspaceHostScope: 'all',
      visibleWorkspaceHostIds: null,
      workspaceStatuses: [],
      pinnedDisplayPolicy: 'single-location',
      defaultHostId: LOCAL_EXECUTION_HOST_ID,
      hostLabelOverrides: new Map(),
      localHostLabel: 'Local'
    }
    const feedCatalog = {
      repos: [repo1],
      projectGroups: [],
      projectGrouping: { projects: [], projectHostSetups: [] }
    }
    const plannedHideOn = planSidebarFeedRows(feedDomains, feedIndex, feedCatalog, feedView, [], {
      botListedWorktreeIdentities: feedHidden
    })
    expect(plannedHideOn.visibleWorktrees.map((w) => w.id)).toEqual([normalRow.id])

    const plannedHideOff = planSidebarFeedRows(
      feedDomains,
      feedIndex,
      feedCatalog,
      feedView,
      [],
      {}
    )
    expect(plannedHideOff.visibleWorktrees.map((w) => w.id)).toEqual([
      explicitTop.id,
      explicitTopChild.id,
      oldStampedTop.id,
      childUnderHome.id,
      normalRow.id
    ])
    const renderedOffRows = plannedHideOff.plan
      .render(new Set())
      .flatMap((row) =>
        row.type === 'item' ? [{ id: row.worktree.id, repoId: row.repo?.id, depth: row.depth }] : []
      )
    expect(renderedOffRows).toEqual([
      { id: explicitTop.id, repoId: repo1.id, depth: 0 },
      { id: explicitTopChild.id, repoId: repo1.id, depth: 1 },
      { id: oldStampedTop.id, repoId: repo1.id, depth: 0 },
      { id: childUnderHome.id, repoId: repo1.id, depth: 0 },
      { id: normalRow.id, repoId: repo1.id, depth: 0 }
    ])
  })

  it('does not re-inject a hidden top-level parent when a released-stamp child stays visible', () => {
    const homeNova = makeFolder('fw-nova-home')
    const topStamp: WorkspaceBotOwner = {
      installationId: INST,
      botId: NOVA_ID,
      how: 'created',
      placement: 'top-level'
    }
    const topParent = makeWorktree('repo-1::/work/top-parent', { botOwner: topStamp })
    const releasedChild = makeWorktree('repo-1::/work/released-child', {
      botOwner: { ...topStamp, released: true }
    })
    const childrenByParent = new Map<string, readonly Worktree[]>([
      [getWorktreeHostIdentity(topParent), [releasedChild]]
    ])
    const hidden = getBotHiddenWorktreeIdentities([homeNova], childrenByParent, {
      rows: [topParent, releasedChild],
      owners: [{ botId: NOVA_ID, hostId: 'local', installationId: INST }]
    })
    const repo1: Repo = {
      id: 'repo-1',
      displayName: 'Repo One',
      path: '/repos/repo-1',
      badgeColor: '#666666',
      addedAt: 1,
      connectionId: null,
      executionHostId: LOCAL_EXECUTION_HOST_ID
    }
    const planned = planSidebarFeedRows(
      {
        workspaces: new Map(),
        activity: new Map(),
        review: new Map(),
        creations: new Map(),
        pairedServerHosts: new Map(),
        pairedServerRows: new Map(),
        repoIcons: new Map(),
        desktop: null,
        projectCatalog: null,
        retention: null
      },
      {
        workspaces: [],
        worktrees: [topParent, releasedChild],
        folderWorkspaces: [],
        repoMap: new Map([[repo1.id, repo1]]),
        repoOf: (w) => (w.repoId === repo1.id ? repo1 : undefined),
        lineageParentIdentities: new Map([
          [getWorktreeHostIdentity(releasedChild), getWorktreeHostIdentity(topParent)]
        ])
      },
      {
        repos: [repo1],
        projectGroups: [],
        projectGrouping: { projects: [], projectHostSetups: [] }
      },
      {
        groupBy: 'repo',
        sortBy: 'name',
        projectOrderBy: 'manual',
        collapsedGroups: new Set(),
        filters: NO_WORKSPACE_ROW_FILTERS,
        workspaceHostScope: 'all',
        visibleWorkspaceHostIds: null,
        workspaceStatuses: [],
        pinnedDisplayPolicy: 'single-location',
        defaultHostId: LOCAL_EXECUTION_HOST_ID,
        hostLabelOverrides: new Map(),
        localHostLabel: 'Local'
      },
      [],
      { botListedWorktreeIdentities: hidden }
    )
    expect(planned.visibleWorktrees.map((w) => w.id)).toEqual([releasedChild.id])
  })
})
