import type { Bot } from '../bot-types'
import type { FolderWorkspace } from '../folder-workspaces/folder-workspace-types'
import { getRepoExecutionHostId, type ExecutionHostId } from '../execution-host/execution-host'
import type { Worktree } from '../worktree/types'
import { getWorktreeHostIdentity } from '../worktree/host-qualified-identity'
import { lineageStoreKeyOfRow } from '../worktree/lineage/cross-store-lineage-resolution'
import { getFolderWorkspaceHostIdentity } from '../folder-workspaces/folder-workspace-worktree'
import {
  buildWorktreeLineageTree,
  getFolderWorkspaceChildWorktrees,
  type FolderWorkspaceChildWorktrees
} from '../folder-workspace-child-worktrees'
import { folderWorkspaceKey } from '../workspace/identity/workspace-scope'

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
  return sortBotsBySidebarOrder(bots, placedAt).flatMap((bot) => {
    const home = folderWorkspaces.find((workspace) => isBotHome(workspace, bot))
    return home ? [{ bot, home }] : []
  })
}

export type BotOwnerMatchTarget = {
  botId: string
  hostId: ExecutionHostId
  installationId?: string
}

/** Matches `row.botOwner` by `(installationId, botId)`, or same-store `botId` before installationId loads. */
export function createBotOwnerMatcher<T extends BotOwnerMatchTarget>(
  targets: readonly T[]
): (row: Pick<Worktree, 'botOwner' | 'hostId'>) => T | undefined {
  const byQualified = new Map<string, T>()
  const byStore = new Map<string, T>()
  for (const t of targets) {
    if (t.installationId) {
      byQualified.set(`${t.installationId}\0${t.botId}`, t)
    } else {
      const store = lineageStoreKeyOfRow({ id: '', hostId: t.hostId })
      if (store !== undefined) {
        byStore.set(`${store}\0${t.botId}`, t)
      }
    }
  }
  return (row) => {
    const owner = row.botOwner
    if (!owner || owner.released) {
      return undefined
    }
    const exact = byQualified.get(`${owner.installationId}\0${owner.botId}`)
    if (exact) {
      return exact
    }
    const store = lineageStoreKeyOfRow({ id: '', hostId: row.hostId })
    return store !== undefined ? byStore.get(`${store}\0${owner.botId}`) : undefined
  }
}

/** True when a stamped workspace was explicitly placed top-level under its project rather than its bot. */
export function isTopLevelBotWorkspace(row: Pick<Worktree, 'botOwner'>): boolean {
  return row.botOwner?.placement === 'top-level'
}

export type BotWorkerStampedInput = {
  rows: readonly Worktree[]
  owner: BotOwnerMatchTarget
}

/** One bot's sidebar workspaces: direct home children plus every row stamped for this bot,
 *  deduplicating stamped descendants beneath their owning parent. */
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
    !row.isArchived && !isTopLevelBotWorkspace(row) && (!row.botOwner || Boolean(matchOwner(row)))
  const childrenOf = (parent: Pick<Worktree, 'id' | 'hostId'>): Worktree[] =>
    (childrenByParentIdentity.get(getWorktreeHostIdentity(parent)) ?? []).filter(belongsToBot)
  const homeChildren = (childrenByParentIdentity.get(homeIdentity) ?? []).filter(belongsToBot)
  const stampedRows = stamped.rows.filter(
    (row) =>
      !row.isArchived &&
      !isTopLevelBotWorkspace(row) &&
      getWorktreeHostIdentity(row) !== homeIdentity &&
      Boolean(matchOwner(row))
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

function collectBotWorktreeIdentities(
  homes: readonly BotHomeWorkspace[],
  childrenByParentIdentity: ReadonlyMap<string, readonly Worktree[]>,
  stamped: { rows: readonly Worktree[]; owners: readonly BotOwnerMatchTarget[] } | undefined,
  includeTopLevel: boolean
): ReadonlySet<string> {
  const identities = new Set<string>()
  const matchOwner = stamped ? createBotOwnerMatcher(stamped.owners) : undefined
  const allowed = (row: Pick<Worktree, 'botOwner'>): boolean =>
    includeTopLevel || !isTopLevelBotWorkspace(row)
  const addSubtree = (root: Worktree): void => {
    const queue = [root]
    for (let i = 0; i < queue.length; i += 1) {
      const row = queue[i]!
      const id = getWorktreeHostIdentity(row)
      if (row.isArchived || !allowed(row) || identities.has(id)) {
        continue
      }
      identities.add(id)
      for (const child of childrenByParentIdentity.get(id) ?? []) {
        if (allowed(child) && (!child.botOwner || matchOwner?.(child))) {
          queue.push(child)
        }
      }
    }
  }
  if (stamped && matchOwner) {
    for (const row of stamped.rows) {
      if (allowed(row) && matchOwner(row)) {
        addSubtree(row)
      }
    }
  }
  for (const home of homes) {
    for (const child of childrenByParentIdentity.get(getFolderWorkspaceHostIdentity(home)) ?? []) {
      if (allowed(child) && (!matchOwner || !child.botOwner || matchOwner(child))) {
        addSubtree(child)
      }
    }
  }
  return identities
}

/** Host identities of the worktrees the Bots section lists: stamped owners first, then the legacy chain walk. */
export function getBotListedWorktreeIdentities(
  homes: readonly BotHomeWorkspace[],
  childrenByParentIdentity: ReadonlyMap<string, readonly Worktree[]>,
  stamped?: { rows: readonly Worktree[]; owners: readonly BotOwnerMatchTarget[] }
): ReadonlySet<string> {
  return collectBotWorktreeIdentities(homes, childrenByParentIdentity, stamped, false)
}

/** Host identities hidden from Projects while Hide bot workspaces is on, including top-level creates. */
export function getBotHiddenWorktreeIdentities(
  homes: readonly BotHomeWorkspace[],
  childrenByParentIdentity: ReadonlyMap<string, readonly Worktree[]>,
  stamped?: { rows: readonly Worktree[]; owners: readonly BotOwnerMatchTarget[] }
): ReadonlySet<string> {
  return collectBotWorktreeIdentities(homes, childrenByParentIdentity, stamped, true)
}
