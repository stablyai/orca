import { groupedBy } from '../../collections/grouped-by'
import type { Bot } from '../../bot-types'
import type { FolderWorkspace } from '../../folder-workspaces/folder-workspace-types'
import { getRepoExecutionHostId, type ExecutionHostId } from '../../execution-host/execution-host'
import type { Worktree } from '../../worktree/types'
import { getWorktreeHostIdentity } from '../../worktree/host-qualified-identity'
import { lineageStoreKeyOfRow } from '../../worktree/lineage/cross-store-lineage-resolution'
import { getFolderWorkspaceHostIdentity } from '../../folder-workspaces/folder-workspace-worktree'
import {
  buildWorktreeLineageTree,
  getFolderWorkspaceChildWorktrees,
  type FolderWorkspaceChildWorktrees
} from '../../folder-workspace-child-worktrees'
import { folderWorkspaceKey } from '../../workspace/identity/workspace-scope'

type BotHomeWorkspace = Pick<FolderWorkspace, 'id' | 'connectionId' | 'executionHostId'>
/** A paired server's bots name that server, not `local`, once the phone has read them. */
export type BotHomeOwner = Pick<Bot, 'folderWorkspaceId'> & {
  hostId: ExecutionHostId
  /** A phone reads these loosely, so their types are checked here. */
  sidebarOrder?: unknown
  createdAt?: unknown
}

/** The bot whose home `workspaceId` is: every chat there is that bot's, and is named by it. */
export function botOfHomeWorkspace<B extends Pick<Bot, 'folderWorkspaceId'>>(
  bots: readonly B[],
  workspaceId: string | null | undefined
): B | null {
  return workspaceId
    ? (bots.find((bot) => folderWorkspaceKey(bot.folderWorkspaceId) === workspaceId) ?? null)
    : null
}

export function isBotHome(workspace: BotHomeWorkspace, bot: BotHomeOwner): boolean {
  return bot.folderWorkspaceId === workspace.id && getRepoExecutionHostId(workspace) === bot.hostId
}

/** A bot's or a group's home is listed as its owner, never as a workspace. */
export function isHome(workspace: BotHomeWorkspace, candidates: readonly BotHomeOwner[]): boolean {
  for (let i = 0; i < candidates.length; i += 1) {
    if (isBotHome(workspace, candidates[i])) {
      return true
    }
  }
  return false
}

/** When a row joined this list, if not when its bot was made: a shared agent's Accept here. */
export type BotPlacedAt<B> = (bot: B) => number | undefined

/** New bots on top, newest first, as Manual sort stamps a new workspace; then the bots a drag placed, in that order. */
export function sortBotsBySidebarOrder<B extends Pick<BotHomeOwner, 'sidebarOrder' | 'createdAt'>>(
  bots: readonly B[],
  placedAt?: BotPlacedAt<B>
): B[] {
  // A drop saves an order for every row, so a row without one is newer than the last drag.
  const placedOrder = (bot: B): number =>
    typeof bot.sidebarOrder === 'number' ? bot.sidebarOrder : Number.NEGATIVE_INFINITY
  const createdAt = (bot: B): number =>
    placedAt?.(bot) ??
    (typeof bot.createdAt === 'number' ? bot.createdAt : Number.NEGATIVE_INFINITY)
  const byKey = (left: number, right: number): number =>
    left === right ? 0 : left < right ? -1 : 1
  return bots
    .map((bot, index) => ({ bot, index }))
    .sort(
      (left, right) =>
        byKey(placedOrder(left.bot), placedOrder(right.bot)) ||
        byKey(createdAt(right.bot), createdAt(left.bot)) ||
        left.index - right.index
    )
    .map(({ bot }) => bot)
}

/** Each bot with its loaded home, in sidebar order; a bot whose home is not loaded yet has nothing to open. */
export function getBotHomes<B extends BotHomeOwner, W extends BotHomeWorkspace>(
  bots: readonly B[],
  folderWorkspaces: readonly W[],
  placedAt?: BotPlacedAt<B>
): { bot: B; home: W }[] {
  if (bots.length === 0 || folderWorkspaces.length === 0) {
    return []
  }
  const ordered = sortBotsBySidebarOrder(bots, placedAt)
  const rows: { bot: B; home: W }[] = []
  // Short lists are cheaper to scan directly.
  const homes =
    bots.length >= 6 && folderWorkspaces.length >= 24
      ? indexBotHomes(bots, folderWorkspaces)
      : undefined
  for (const bot of ordered) {
    const home = homes
      ? homes.get(bot.folderWorkspaceId)?.get(bot.hostId)
      : folderWorkspaces.find((workspace) => isBotHome(workspace, bot))
    if (home) {
      rows.push({ bot, home })
    }
  }
  return rows
}

export function indexBotHomes<W extends BotHomeWorkspace>(
  bots: readonly BotHomeOwner[],
  folderWorkspaces: readonly W[]
): Map<string, Map<ExecutionHostId, W | null>> {
  // A null entry requests the first matching folder on that host.
  const requested = new Map<string, Map<ExecutionHostId, W | null>>()
  let remaining = 0
  for (const bot of bots) {
    let hosts = requested.get(bot.folderWorkspaceId)
    if (!hosts) {
      hosts = new Map()
      requested.set(bot.folderWorkspaceId, hosts)
    }
    if (!hosts.has(bot.hostId)) {
      hosts.set(bot.hostId, null)
      remaining += 1
    }
  }
  for (const workspace of folderWorkspaces) {
    const hosts = requested.get(workspace.id)
    if (!hosts) {
      continue
    }
    const hostId = getRepoExecutionHostId(workspace)
    if (hosts.get(hostId) === null) {
      hosts.set(hostId, workspace)
      remaining -= 1
      if (remaining === 0) {
        break
      }
    }
  }
  return requested
}

export type BotOwnerMatchTarget = {
  botId: string
  hostId: ExecutionHostId
  installationId?: string
}

function botStampKey(installationId: string, botId: string): string {
  return `${installationId}\0${botId}`
}

function botStoreKey(hostId: Worktree['hostId'], botId: string): string | undefined {
  const store = lineageStoreKeyOfRow({ id: '', hostId })
  return store !== undefined ? `${store}\0${botId}` : undefined
}

/** Matches `row.botOwner` by `(installationId, botId)`, or same-store `botId` before installationId loads. */
export function createBotOwnerMatcher<T extends BotOwnerMatchTarget>(
  targets: readonly T[]
): (row: Pick<Worktree, 'botOwner' | 'hostId'>) => T | undefined {
  const byQualified = new Map<string, T>()
  const byStore = new Map<string, T>()
  for (const t of targets) {
    if (t.installationId) {
      byQualified.set(botStampKey(t.installationId, t.botId), t)
    } else {
      const key = botStoreKey(t.hostId, t.botId)
      if (key !== undefined) {
        byStore.set(key, t)
      }
    }
  }
  return (row) => {
    const owner = row.botOwner
    if (!owner || owner.released) {
      return undefined
    }
    const exact = byQualified.get(botStampKey(owner.installationId, owner.botId))
    if (exact) {
      return exact
    }
    const key = botStoreKey(row.hostId, owner.botId)
    return key !== undefined ? byStore.get(key) : undefined
  }
}

/** True when a stamped workspace was created top-level without a parent lineage link. */
export function isTopLevelBotWorkspace(row: Pick<Worktree, 'botOwner'>): boolean {
  return row.botOwner?.placement === 'top-level'
}

export type BotWorkerStampedInput = {
  linkedRoots?: readonly Worktree[]
  rows: readonly Worktree[]
  owner: BotOwnerMatchTarget
}

/** Limit each bot to its candidate stamps. Matching still checks the host and release state. */
export function createBotWorkerStampsLookup(
  rows: readonly Worktree[],
  ownerCount?: number
): (owner: BotOwnerMatchTarget) => BotWorkerStampedInput {
  if ((ownerCount !== undefined && ownerCount <= 1) || rows.length === 0) {
    return (owner) => ({ owner, rows })
  }
  let byInstallation: Map<string | undefined, Worktree[]> | undefined
  let byStore: Map<string | undefined, Worktree[]> | undefined
  return (owner) => {
    if (owner.installationId) {
      byInstallation ??= groupedBy(
        rows,
        (row) => row.botOwner && botStampKey(row.botOwner.installationId, row.botOwner.botId)
      )
      return {
        owner,
        rows: byInstallation.get(botStampKey(owner.installationId, owner.botId)) ?? []
      }
    }
    byStore ??= groupedBy(
      rows,
      (row) => row.botOwner && botStoreKey(row.hostId, row.botOwner.botId)
    )
    const key = botStoreKey(owner.hostId, owner.botId)
    return { owner, rows: key === undefined ? [] : (byStore.get(key) ?? []) }
  }
}

/** One bot's sidebar workspaces: direct home children plus every row stamped for this bot
 *  (including top-level creates), deduplicating stamped descendants beneath their owning parent. */
export function getBotWorkerWorktrees(
  home: BotHomeWorkspace,
  childrenByParentIdentity: ReadonlyMap<string, readonly Worktree[]>,
  stamped?: BotWorkerStampedInput
): FolderWorkspaceChildWorktrees {
  const homeIdentity = getFolderWorkspaceHostIdentity(home)
  if (!stamped) {
    return getFolderWorkspaceChildWorktrees(homeIdentity, childrenByParentIdentity)
  }
  const matchOwner = createBotOwnerMatcher([stamped.owner])
  const belongsToBot = (row: Worktree): boolean =>
    !row.isArchived && (!row.botOwner || Boolean(matchOwner(row)))
  const linkedRoots = (stamped.linkedRoots ?? []).filter(
    (row) => !row.isArchived && (!row.botOwner || row.botOwner.released)
  )
  // Released ownership stays with the linked project branch, including beneath unstamped parents.
  const linkedParents = new Set(linkedRoots.map(getWorktreeHostIdentity))
  const linkedChildren = new Map<string, Worktree[]>()
  for (const id of linkedParents) {
    if (id === homeIdentity) {
      continue
    }
    const children = (childrenByParentIdentity.get(id) ?? []).filter(
      (row) => !row.isArchived && (row.botOwner?.released || belongsToBot(row))
    )
    linkedChildren.set(id, children)
    for (const child of children) {
      linkedParents.add(getWorktreeHostIdentity(child))
    }
  }
  const childrenOf = (parent: Worktree): Worktree[] => {
    const id = getWorktreeHostIdentity(parent)
    return linkedChildren.get(id) ?? (childrenByParentIdentity.get(id) ?? []).filter(belongsToBot)
  }
  const homeChildren = [
    ...(childrenByParentIdentity.get(homeIdentity) ?? []).filter(belongsToBot),
    ...linkedRoots
  ]
  const stampedRows = stamped.rows.filter(
    (row) =>
      !row.isArchived && getWorktreeHostIdentity(row) !== homeIdentity && Boolean(matchOwner(row))
  )
  if (stampedRows.length === 0) {
    return buildWorktreeLineageTree(homeChildren, childrenOf)
  }

  const walk = (
    start: readonly Worktree[],
    seen: Set<string>,
    onChild?: (childId: string) => void
  ): void => {
    const queue = [...start]
    for (let i = 0; i < queue.length; i += 1) {
      const id = getWorktreeHostIdentity(queue[i]!)
      if (seen.has(id)) {
        continue
      }
      seen.add(id)
      for (const child of childrenOf(queue[i]!)) {
        const childId = getWorktreeHostIdentity(child)
        onChild?.(childId)
        if (!seen.has(childId)) {
          queue.push(child)
        }
      }
    }
  }

  // Rows already reachable beneath another node owned by this bot stay nested, not duplicated as roots.
  const nested = new Set<string>()
  walk([...homeChildren, ...stampedRows], new Set(), (childId) => nested.add(childId))

  const roots: Worktree[] = []
  const reached = new Set<string>()
  const addRoot = (row: Worktree): void => {
    if (!reached.has(getWorktreeHostIdentity(row))) {
      roots.push(row)
      walk([row], reached)
    }
  }
  homeChildren.forEach(addRoot)
  stampedRows.filter((row) => !nested.has(getWorktreeHostIdentity(row))).forEach(addRoot)
  // Any stamped row still unreached sits in a lineage cycle; root one member so the component lists.
  stampedRows.forEach(addRoot)
  return buildWorktreeLineageTree(roots, childrenOf)
}

/** Host identities hidden from Projects while Hide bot workspaces is on: bot-listed rows plus top-level creates. */
export function getBotHiddenWorktreeIdentities(
  homes: readonly BotHomeWorkspace[],
  childrenByParentIdentity: ReadonlyMap<string, readonly Worktree[]>,
  stamped?: { rows: readonly Worktree[]; owners: readonly BotOwnerMatchTarget[] }
): ReadonlySet<string> {
  const identities = new Set<string>()
  const matchOwner = stamped ? createBotOwnerMatcher(stamped.owners) : undefined
  const addSubtree = (root: Worktree): void => {
    const queue = [root]
    for (let i = 0; i < queue.length; i += 1) {
      const row = queue[i]!
      const id = getWorktreeHostIdentity(row)
      if (row.isArchived || identities.has(id)) {
        continue
      }
      identities.add(id)
      for (const child of childrenByParentIdentity.get(id) ?? []) {
        if (!child.botOwner || matchOwner?.(child)) {
          queue.push(child)
        }
      }
    }
  }
  if (stamped && matchOwner) {
    for (const row of stamped.rows) {
      if (matchOwner(row)) {
        addSubtree(row)
      }
    }
  }
  for (const home of homes) {
    for (const child of childrenByParentIdentity.get(getFolderWorkspaceHostIdentity(home)) ?? []) {
      if (!matchOwner || !child.botOwner || matchOwner(child)) {
        addSubtree(child)
      }
    }
  }
  return identities
}
