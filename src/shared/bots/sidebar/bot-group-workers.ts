// Host-scoped routing of group-originated worker workspaces under BotGroup rows in the Bots sidebar.
import type { ExecutionHostId } from '../../execution-host/execution-host'
import {
  buildWorktreeLineageTree,
  type FolderWorkspaceChildWorktrees
} from '../../folder-workspace-child-worktrees'
import type { FolderWorkspace } from '../../folder-workspaces/folder-workspace-types'
import { getFolderWorkspaceHostIdentity } from '../../folder-workspaces/folder-workspace-worktree'
import { getWorktreeHostIdentity } from '../../worktree/host-qualified-identity'
import { lineageStoreKeyOfRow } from '../../worktree/lineage/cross-store-lineage-resolution'
import type { WorktreeStatus } from '../../worktree/row-display/worktree-status-rollup'
import type { Worktree } from '../../worktree/types'
import { botGroupSessionIds, isBotGroupMemberSession } from '../groups/bot-group'
import type { BotGroup } from '../groups/bot-group-schema'
import {
  createBotOwnerMatcher,
  createBotWorkerStampsLookup,
  getBotWorkerWorktrees
} from '../workspaces/bot-homes'
import type { BotRowLine } from './bot-row-line'
import type { BotGroupWorkersUnder } from './bot-sidebar-view'
import {
  botFoldLiveStatus,
  countLiveBotWorkspaces,
  type BotWorkspaceLiveCounts
} from './bot-sidebar-workspaces'

type BotHomeWorkspace = Pick<FolderWorkspace, 'id' | 'connectionId' | 'executionHostId'>

export type BotGroupWorkerTarget = Pick<
  BotGroup,
  'id' | 'members' | 'formerSessionIds' | 'threads'
> & {
  hostId: ExecutionHostId
}

type BotGroupOwnerBotLike = {
  id: string
  hostId: ExecutionHostId
}

type BotGroupSessionLookup<G extends BotGroupWorkerTarget> = {
  findGroup: (hostId: ExecutionHostId, originChatSessionId: string | undefined) => G | undefined
  sessionIdsForHost: (hostId: ExecutionHostId) => ReadonlySet<string>
}

export type BotGroupPartitionedWorkers<B> = FolderWorkspaceChildWorktrees & {
  ownerBotByIdentity: ReadonlyMap<string, B | null>
}

export type PartitionedBotAndGroupWorkers<B> = {
  byBotEntryKey: ReadonlyMap<string, FolderWorkspaceChildWorktrees>
  byGroupEntryKey: ReadonlyMap<string, BotGroupPartitionedWorkers<B>>
}

const BOT_GROUP_WORKERS_FOLD_PREFIX = 'bot-group-workers:'
const EMPTY_SESSIONS: ReadonlySet<string> = new Set()

function hostSessionKey(hostId: ExecutionHostId, sessionId: string): string {
  return `${hostId}\0${sessionId}`
}

/** Host-scoped collapse key for a bot group row's worker tree in `collapsedGroups`. */
export function botGroupWorkersFoldKey(group: { hostId: ExecutionHostId; id: string }): string {
  return `${BOT_GROUP_WORKERS_FOLD_PREFIX}${group.hostId}/${group.id}`
}

export function isBotGroupFolded(
  collapsedGroups: ReadonlySet<string>,
  group: { hostId: ExecutionHostId; id: string }
): boolean {
  return collapsedGroups.has(botGroupWorkersFoldKey(group))
}

export function toggleBotGroupFold(
  collapsedGroups: ReadonlySet<string>,
  group: { hostId: ExecutionHostId; id: string }
): Set<string> {
  const key = botGroupWorkersFoldKey(group)
  const next = new Set(collapsedGroups)
  if (next.has(key)) {
    next.delete(key)
  } else {
    next.add(key)
  }
  return next
}

/** Indexes every group's main-room and thread-room member sessions (current and former), scoped by host. */
export function createBotGroupSessionLookup<G extends BotGroupWorkerTarget>(
  groups: readonly G[]
): BotGroupSessionLookup<G> {
  const byHostAndSession = new Map<string, G>()
  const byHost = new Map<ExecutionHostId, Set<string>>()
  for (const group of groups) {
    const sessions = botGroupSessionIds([group, ...(group.threads ?? [])])
    let hostSessions = byHost.get(group.hostId)
    for (const sessionId of sessions) {
      if (!isBotGroupMemberSession(sessionId)) {
        continue
      }
      const key = hostSessionKey(group.hostId, sessionId)
      if (!byHostAndSession.has(key)) {
        byHostAndSession.set(key, group)
      }
      if (!hostSessions) {
        hostSessions = new Set()
        byHost.set(group.hostId, hostSessions)
      }
      hostSessions.add(sessionId)
    }
  }
  return {
    findGroup: (hostId, originChatSessionId) =>
      isBotGroupMemberSession(originChatSessionId)
        ? byHostAndSession.get(hostSessionKey(hostId, originChatSessionId))
        : undefined,
    sessionIdsForHost: (hostId) => byHost.get(hostId) ?? EMPTY_SESSIONS
  }
}

/** Matches a worker to a Bot group strictly by `(ownerHostId, botOwner.originChatSessionId)`, never by title. */
export function resolveWorkerBotGroup<G extends BotGroupWorkerTarget>(
  worktree: Pick<Worktree, 'botOwner'>,
  ownerHostId: ExecutionHostId,
  lookup: Pick<BotGroupSessionLookup<G>, 'findGroup'>
): G | undefined {
  const owner = worktree.botOwner
  if (!owner || owner.released) {
    return undefined
  }
  return lookup.findGroup(ownerHostId, owner.originChatSessionId)
}

/** Resolves a worker's owning bot (for avatar rendering under a group row) using host-scoped identity matching. */
export function resolveGroupWorkerOwnerBot<B extends BotGroupOwnerBotLike>(
  worktree: Pick<Worktree, 'botOwner' | 'hostId'>,
  bots: readonly B[],
  installations?: ReadonlyMap<ExecutionHostId, string>
): B | null {
  if (!worktree.botOwner || worktree.botOwner.released || bots.length === 0) {
    return null
  }
  const match = createBotOwnerMatcher(
    bots.map((bot) => ({
      bot,
      botId: bot.id,
      hostId: bot.hostId,
      installationId: installations?.get(bot.hostId)
    }))
  )
  return match(worktree)?.bot ?? null
}

/** Excludes workers whose live `originChatSessionId` belongs to a listed group on the bot's host. */
export function filterBotWorkspacesExcludingGroupSessions<W extends Pick<Worktree, 'botOwner'>>(
  worktrees: readonly W[],
  groupSessionIds: ReadonlySet<string>
): W[] {
  if (groupSessionIds.size === 0 || worktrees.length === 0) {
    return [...worktrees]
  }
  return worktrees.filter((worktree) => {
    const owner = worktree.botOwner
    return (
      !owner ||
      owner.released ||
      !isBotGroupMemberSession(owner.originChatSessionId) ||
      !groupSessionIds.has(owner.originChatSessionId)
    )
  })
}

type GroupAccumulator<B> = {
  roots: Worktree[]
  seenRoots: Set<string>
  lineage: Map<string, Worktree[]>
  ownerBotByIdentity: Map<string, B | null>
}

const emptyGroupPartition = <B>(): BotGroupPartitionedWorkers<B> => ({
  childWorktrees: [],
  lineageChildrenByParentIdentity: new Map(),
  ownerBotByIdentity: new Map()
})

function collectSubtree<B>(
  root: Worktree,
  sourceLineage: ReadonlyMap<string, readonly Worktree[]>,
  targetLineage: Map<string, Worktree[]> | null,
  ownerBotByIdentity: Map<string, B | null> | null,
  ownerBot: B | null,
  claimedIdentities: Set<string>
): void {
  const queue: Worktree[] = [root]
  const seen = new Set<string>()
  for (let i = 0; i < queue.length; i += 1) {
    const identity = getWorktreeHostIdentity(queue[i]!)
    if (seen.has(identity)) {
      continue
    }
    seen.add(identity)
    claimedIdentities.add(identity)
    if (ownerBotByIdentity && !ownerBotByIdentity.has(identity)) {
      ownerBotByIdentity.set(identity, ownerBot)
    }
    const children = sourceLineage.get(identity)
    if (!children?.length) {
      continue
    }
    if (targetLineage) {
      const existing = targetLineage.get(identity)
      if (existing) {
        const existingIds = new Set(existing.map(getWorktreeHostIdentity))
        for (const child of children) {
          if (!existingIds.has(getWorktreeHostIdentity(child))) {
            existing.push(child)
          }
        }
      } else {
        targetLineage.set(identity, [...children])
      }
    }
    queue.push(...children)
  }
}

function pruneLineageForRoots(
  roots: readonly Worktree[],
  source: ReadonlyMap<string, Worktree[]>
): Map<string, Worktree[]> {
  const kept = new Map<string, Worktree[]>()
  const queue: Worktree[] = [...roots]
  const seen = new Set<string>()
  for (let i = 0; i < queue.length; i += 1) {
    const id = getWorktreeHostIdentity(queue[i]!)
    if (seen.has(id)) {
      continue
    }
    seen.add(id)
    const children = source.get(id)
    if (children?.length) {
      kept.set(id, children)
      queue.push(...children)
    }
  }
  return kept
}

function findUnownedGroupForStamp<G extends BotGroupWorkerTarget>(
  row: Worktree,
  groups: readonly { group: G; installationId?: string }[],
  lookup: BotGroupSessionLookup<G>
): G | undefined {
  const owner = row.botOwner
  if (!owner || owner.released || !isBotGroupMemberSession(owner.originChatSessionId)) {
    return undefined
  }
  const rowStore = lineageStoreKeyOfRow({ id: '', hostId: row.hostId })
  return groups.find(({ group, installationId }) => {
    const hostMatches = installationId
      ? installationId === owner.installationId
      : lineageStoreKeyOfRow({ id: '', hostId: group.hostId }) === rowStore
    return hostMatches && lookup.findGroup(group.hostId, owner.originChatSessionId) === group
  })?.group
}

function appendUnclaimedRoot<B>(
  root: Worktree,
  acc: GroupAccumulator<B>,
  childrenByParentIdentity: ReadonlyMap<string, readonly Worktree[]>,
  claimedIdentities: Set<string>
): void {
  const id = getWorktreeHostIdentity(root)
  if (acc.seenRoots.has(id)) {
    return
  }
  acc.seenRoots.add(id)
  acc.roots.push(root)
  const subtree = buildWorktreeLineageTree([root], (parent) =>
    (childrenByParentIdentity.get(getWorktreeHostIdentity(parent)) ?? []).filter(
      (child) => !child.isArchived
    )
  )
  collectSubtree(
    root,
    subtree.lineageChildrenByParentIdentity,
    acc.lineage,
    acc.ownerBotByIdentity,
    null,
    claimedIdentities
  )
}

function routeBotTreeToGroups<B extends BotGroupOwnerBotLike, G extends BotGroupWorkerTarget>(
  bot: B,
  tree: FolderWorkspaceChildWorktrees,
  lookup: BotGroupSessionLookup<G>,
  groupAccByGroup: ReadonlyMap<G, GroupAccumulator<B>>,
  claimedIdentities: Set<string>
): FolderWorkspaceChildWorktrees {
  const keptRoots: Worktree[] = []
  for (const root of tree.childWorktrees) {
    const matched = resolveWorkerBotGroup(root, bot.hostId, lookup)
    const acc = matched ? groupAccByGroup.get(matched) : undefined
    if (acc) {
      const rootId = getWorktreeHostIdentity(root)
      if (!acc.seenRoots.has(rootId)) {
        acc.seenRoots.add(rootId)
        acc.roots.push(root)
      }
      collectSubtree(
        root,
        tree.lineageChildrenByParentIdentity,
        acc.lineage,
        acc.ownerBotByIdentity,
        bot,
        claimedIdentities
      )
    } else {
      keptRoots.push(root)
      collectSubtree(root, tree.lineageChildrenByParentIdentity, null, null, bot, claimedIdentities)
    }
  }
  return {
    childWorktrees: keptRoots,
    lineageChildrenByParentIdentity:
      keptRoots.length === tree.childWorktrees.length
        ? tree.lineageChildrenByParentIdentity
        : pruneLineageForRoots(keptRoots, tree.lineageChildrenByParentIdentity)
  }
}

function routeOrphanedGroupWorktrees<B, G extends BotGroupWorkerTarget>(
  groups: readonly { group: G; home: BotHomeWorkspace; installationId?: string }[],
  stampedRows: readonly Worktree[],
  childrenByParentIdentity: ReadonlyMap<string, readonly Worktree[]>,
  lookup: BotGroupSessionLookup<G>,
  groupAccByGroup: ReadonlyMap<G, GroupAccumulator<B>>,
  claimedIdentities: Set<string>
): void {
  for (const row of stampedRows) {
    if (row.isArchived || claimedIdentities.has(getWorktreeHostIdentity(row))) {
      continue
    }
    const matched = findUnownedGroupForStamp(row, groups, lookup)
    const acc = matched ? groupAccByGroup.get(matched) : undefined
    if (acc) {
      appendUnclaimedRoot(row, acc, childrenByParentIdentity, claimedIdentities)
    }
  }
  for (const { group, home } of groups) {
    const acc = groupAccByGroup.get(group)!
    for (const child of childrenByParentIdentity.get(getFolderWorkspaceHostIdentity(home)) ?? []) {
      const liveBotOwned = Boolean(child.botOwner && !child.botOwner.released)
      if (
        !child.isArchived &&
        !liveBotOwned &&
        !claimedIdentities.has(getWorktreeHostIdentity(child))
      ) {
        appendUnclaimedRoot(child, acc, childrenByParentIdentity, claimedIdentities)
      }
    }
  }
}

type BotPartitionInput<B> = {
  entryKey: string
  bot: B
  home: BotHomeWorkspace
  installationId?: string
}

type GroupPartitionInput<G> = {
  entryKey: string
  group: G
  home: BotHomeWorkspace
  installationId?: string
}

/** Partitions worker workspaces across bots and groups so every worker appears in strictly one place. */
export function partitionBotAndGroupWorkers<
  B extends BotGroupOwnerBotLike,
  G extends BotGroupWorkerTarget
>(input: {
  bots: readonly BotPartitionInput<B>[]
  groups: readonly GroupPartitionInput<G>[]
  childrenByParentIdentity: ReadonlyMap<string, readonly Worktree[]>
  stampedRows: readonly Worktree[]
  placement?: BotGroupWorkersUnder
}): PartitionedBotAndGroupWorkers<B> {
  const placement = input.placement ?? 'group'
  const stampsFor = createBotWorkerStampsLookup(input.stampedRows, input.bots.length)
  const byBotEntryKey = new Map<string, FolderWorkspaceChildWorktrees>()
  const byGroupEntryKey = new Map<string, BotGroupPartitionedWorkers<B>>()
  const botTrees = input.bots.map((entry) => ({
    entry,
    tree: getBotWorkerWorktrees(
      entry.home,
      input.childrenByParentIdentity,
      stampsFor({
        botId: entry.bot.id,
        hostId: entry.bot.hostId,
        installationId: entry.installationId
      })
    )
  }))

  if (placement !== 'group' || input.groups.length === 0) {
    for (const { entry, tree } of botTrees) {
      byBotEntryKey.set(entry.entryKey, tree)
    }
    for (const { entryKey } of input.groups) {
      byGroupEntryKey.set(entryKey, emptyGroupPartition())
    }
    return { byBotEntryKey, byGroupEntryKey }
  }

  const lookup = createBotGroupSessionLookup(input.groups.map((entry) => entry.group))
  const claimedIdentities = new Set<string>()
  const groupAccByGroup = new Map<G, GroupAccumulator<B>>(
    input.groups.map(({ group }) => [
      group,
      { roots: [], seenRoots: new Set(), lineage: new Map(), ownerBotByIdentity: new Map() }
    ])
  )
  for (const { entry, tree } of botTrees) {
    byBotEntryKey.set(
      entry.entryKey,
      routeBotTreeToGroups(entry.bot, tree, lookup, groupAccByGroup, claimedIdentities)
    )
  }
  routeOrphanedGroupWorktrees(
    input.groups,
    input.stampedRows,
    input.childrenByParentIdentity,
    lookup,
    groupAccByGroup,
    claimedIdentities
  )
  for (const { entryKey, group } of input.groups) {
    const acc = groupAccByGroup.get(group)!
    const tree = buildWorktreeLineageTree(
      acc.roots,
      (parent) => acc.lineage.get(getWorktreeHostIdentity(parent)) ?? []
    )
    byGroupEntryKey.set(entryKey, {
      childWorktrees: tree.childWorktrees,
      lineageChildrenByParentIdentity: tree.lineageChildrenByParentIdentity,
      ownerBotByIdentity: acc.ownerBotByIdentity
    })
  }
  return { byBotEntryKey, byGroupEntryKey }
}

/** Exact folded working and permission counts for a group's workers, matching folded bot semantics. */
export function countGroupWorkerStatuses(
  statuses: Iterable<WorktreeStatus>
): BotWorkspaceLiveCounts {
  return countLiveBotWorkspaces(statuses)
}

/** What a group row's second line and corner status show when folded with active workers. */
export function selectBotGroupFoldedRowLine(input: {
  folded: boolean
  offline: boolean
  isWindowMarker: boolean
  counts: BotWorkspaceLiveCounts
  needsYouCount: number
  activityLine: BotRowLine
}): { line: BotRowLine; foldedStatus: 'permission' | 'working' | null } {
  if (input.offline) {
    return { line: input.activityLine, foldedStatus: null }
  }
  if (input.isWindowMarker) {
    return { line: input.activityLine, foldedStatus: botFoldLiveStatus(input.counts) }
  }
  if (!input.folded) {
    return { line: input.activityLine, foldedStatus: null }
  }
  const foldedStatus = botFoldLiveStatus(input.counts)
  if (input.counts.permission > 0 && input.needsYouCount === 0) {
    return { line: { kind: 'needYouElsewhere', count: input.counts.permission }, foldedStatus }
  }
  if (input.counts.working > 0) {
    return { line: { kind: 'workingElsewhere', count: input.counts.working }, foldedStatus }
  }
  return { line: input.activityLine, foldedStatus }
}
