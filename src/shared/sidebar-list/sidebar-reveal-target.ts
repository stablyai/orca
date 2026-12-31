// Where the sidebar lists what is in front: a Projects row, a Bots row, or no row (and why).
// Derived on demand from state that already exists; nothing here is stored.
import type { ExecutionHostId } from '../execution-host/execution-host'
import { getRepoExecutionHostId } from '../execution-host/execution-host'
import {
  partitionBotAndGroupWorkers,
  type BotGroupWorkerTarget
} from '../bots/sidebar/bot-group-workers'
import type { BotGroupWorkersUnder } from '../bots/sidebar/bot-sidebar-view'
import { createBotWorkerStampsLookup, getBotWorkerWorktrees } from '../bots/workspaces/bot-homes'
import type { FolderWorkspace } from '../folder-workspaces/folder-workspace-types'
import type { Worktree } from '../worktree/types'
import {
  composeWorktreeHostIdentity,
  getWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '../worktree/host-qualified-identity'
import { parseWorkspaceKey } from '../workspace/identity/workspace-scope'

export type SidebarRevealNoneReason =
  | 'no-workspace'
  | 'full-page-view'
  | 'archived'
  | 'bots-off'
  | 'projects-hidden'
  | 'bot-hidden'

type WorkerRef = Pick<Worktree, 'id' | 'hostId'>

export type SidebarBotsRevealTarget = {
  section: 'bots'
  /** The bot's or group's row, `hostId/id`. */
  entryKey: string
  /** The bot chat whose tab is in front. */
  chatId?: string
  /** The active workspace is one of the bot's worker lines; `ancestors` are the lines above it, root first. */
  worker?: {
    id: string
    hostId: ExecutionHostId | null
    /** The line's host identity, as its row is keyed. */
    identity: string
    ancestors: readonly WorkerRef[]
  }
  /** The owner's host is down: its row lists nothing under it, so the row is as deep as it goes. */
  hostDown: boolean
}

export type SidebarRevealTarget =
  | { section: 'projects'; worktreeId: string; executionHostId: ExecutionHostId | null }
  | SidebarBotsRevealTarget
  | { section: 'none'; reason: SidebarRevealNoneReason }

/** A bot's or a group's row in the Bots section, with its home. */
export type SidebarRevealOwner = {
  kind: 'bot' | 'group'
  entryKey: string
  home: Pick<FolderWorkspace, 'id' | 'connectionId' | 'executionHostId'>
  /** Optional bot identity for matching stamped `row.botOwner` before falling back to lineage. */
  botId?: string
  /** Optional group metadata for routing group-originated workers under the group row. */
  group?: BotGroupWorkerTarget
  hostId: ExecutionHostId
  installationId?: string
  paused: boolean
}

/** The bot or group row a worker line sits under, and the lines between them. */
export type BotWorkerOwnership = { entryKey: string; ancestors: readonly WorkerRef[] }

function recordTreeOwners(
  result: Map<string, BotWorkerOwnership>,
  entryKey: string,
  childWorktrees: readonly Worktree[],
  lineageChildrenByParentIdentity: ReadonlyMap<string, readonly Worktree[]>
): void {
  const queue: { line: Worktree; ancestors: readonly WorkerRef[] }[] = childWorktrees.map(
    (line) => ({ line, ancestors: [] })
  )
  const visited = new Set<string>()
  for (let i = 0; i < queue.length; i += 1) {
    const { line, ancestors } = queue[i]!
    const id = getWorktreeHostIdentity(line)
    if (visited.has(id)) {
      continue
    }
    visited.add(id)
    if (!result.has(id)) {
      result.set(id, { entryKey, ancestors })
    }
    const below = [...ancestors, { id: line.id, hostId: line.hostId }]
    for (const child of lineageChildrenByParentIdentity.get(id) ?? []) {
      queue.push({ line: child, ancestors: below })
    }
  }
}

function buildGroupedBotWorkerOwners(
  owners: readonly SidebarRevealOwner[],
  groupOwners: readonly {
    entryKey: string
    group: BotGroupWorkerTarget
    home: SidebarRevealOwner['home']
    installationId?: string
  }[],
  childrenByParentIdentity: ReadonlyMap<string, readonly Worktree[]>,
  rows: readonly Worktree[],
  groupWorkersUnder: BotGroupWorkersUnder
): Map<string, BotWorkerOwnership> {
  const result = new Map<string, BotWorkerOwnership>()
  const botOwners = owners.flatMap((owner) =>
    owner.kind === 'bot' && owner.botId
      ? [
          {
            entryKey: owner.entryKey,
            bot: { id: owner.botId, hostId: owner.hostId ?? getRepoExecutionHostId(owner.home) },
            home: owner.home,
            installationId: owner.installationId
          }
        ]
      : []
  )
  const partitioned = partitionBotAndGroupWorkers({
    bots: botOwners,
    groups: groupOwners,
    childrenByParentIdentity,
    stampedRows: rows,
    placement: groupWorkersUnder
  })
  for (const { entryKey } of groupOwners) {
    const tree = partitioned.byGroupEntryKey.get(entryKey)
    if (tree) {
      recordTreeOwners(result, entryKey, tree.childWorktrees, tree.lineageChildrenByParentIdentity)
    }
  }
  for (const { entryKey } of botOwners) {
    const tree = partitioned.byBotEntryKey.get(entryKey)
    if (tree) {
      recordTreeOwners(result, entryKey, tree.childWorktrees, tree.lineageChildrenByParentIdentity)
    }
  }
  for (const owner of owners) {
    if (owner.kind !== 'bot' || owner.botId) {
      continue
    }
    const { childWorktrees, lineageChildrenByParentIdentity } = getBotWorkerWorktrees(
      owner.home,
      childrenByParentIdentity
    )
    recordTreeOwners(result, owner.entryKey, childWorktrees, lineageChildrenByParentIdentity)
  }
  return result
}

/** Each worker line's bot or group row, by host identity, matching the exact tree the Bots section renders. */
export function buildBotWorkerOwners(
  owners: readonly SidebarRevealOwner[],
  childrenByParentIdentity: ReadonlyMap<string, readonly Worktree[]>,
  rows: readonly Worktree[] = [],
  groupWorkersUnder: BotGroupWorkersUnder = 'group'
): ReadonlyMap<string, BotWorkerOwnership> {
  const groupOwners = owners.flatMap((owner) =>
    owner.kind === 'group' && owner.group
      ? [
          {
            entryKey: owner.entryKey,
            group: owner.group,
            home: owner.home,
            installationId: owner.installationId
          }
        ]
      : []
  )
  if (groupWorkersUnder === 'group' && groupOwners.length > 0) {
    return buildGroupedBotWorkerOwners(
      owners,
      groupOwners,
      childrenByParentIdentity,
      rows,
      groupWorkersUnder
    )
  }
  const result = new Map<string, BotWorkerOwnership>()
  const stampsFor = createBotWorkerStampsLookup(rows, owners.length)
  for (const owner of owners) {
    if (owner.kind !== 'bot') {
      continue
    }
    const stamped = owner.botId
      ? stampsFor({
          botId: owner.botId,
          hostId: owner.hostId ?? getRepoExecutionHostId(owner.home),
          installationId: owner.installationId
        })
      : undefined
    const { childWorktrees, lineageChildrenByParentIdentity } = getBotWorkerWorktrees(
      owner.home,
      childrenByParentIdentity,
      stamped
    )
    recordTreeOwners(result, owner.entryKey, childWorktrees, lineageChildrenByParentIdentity)
  }
  return result
}

export type SidebarWorkspaceOwnerInputs = {
  botsEnabled: boolean
  /** Hide bot workspaces: on, the Bots section is a worker's only listing. */
  hideBotCreatedWorkspaces: boolean
  owners: readonly SidebarRevealOwner[]
  isHidden: (owner: SidebarRevealOwner) => boolean
  isHostDown: (hostId: ExecutionHostId) => boolean
  getWorkerOwners: () => ReadonlyMap<string, BotWorkerOwnership>
}

export type SidebarWorkspaceOwner =
  | { section: 'projects' }
  | Omit<SidebarBotsRevealTarget, 'chatId'>
  | { section: 'none'; reason: 'bots-off' | 'bot-hidden' }

function ownerOfHome(
  owners: readonly SidebarRevealOwner[],
  workspaceId: string,
  hostId: ExecutionHostId | null
): SidebarRevealOwner | null {
  const scope = parseWorkspaceKey(workspaceId)
  if (scope?.type !== 'folder') {
    return null
  }
  return (
    owners.find(
      (owner) =>
        owner.home.id === scope.folderWorkspaceId &&
        (!hostId || getRepoExecutionHostId(owner.home) === hostId)
    ) ?? null
  )
}

function ownerOfWorker(
  workerOwners: ReadonlyMap<string, BotWorkerOwnership>,
  workspaceId: string,
  hostId: ExecutionHostId | null
): (BotWorkerOwnership & { identity: string }) | null {
  if (hostId) {
    const identity = composeWorktreeHostIdentity(hostId, workspaceId)
    const ownership = workerOwners.get(identity)
    return ownership ? { ...ownership, identity } : null
  }
  // No host named: only an unambiguous match counts, so a same-id twin on another host never wins.
  let found: (BotWorkerOwnership & { identity: string }) | null = null
  for (const [identity, ownership] of workerOwners) {
    if (getWorktreeIdFromHostIdentity(identity) === workspaceId) {
      if (found) {
        return null
      }
      found = { ...ownership, identity }
    }
  }
  return found
}

/** Which section lists a workspace: Bots for a bot's or group's home and for a bot's worker lines
 *  while Hide bot workspaces is on; Projects otherwise. */
export function resolveSidebarWorkspaceOwner(
  input: SidebarWorkspaceOwnerInputs,
  workspaceId: string,
  hostId: ExecutionHostId | null
): SidebarWorkspaceOwner {
  const home = ownerOfHome(input.owners, workspaceId, hostId)
  if (home) {
    if (!input.botsEnabled) {
      return { section: 'none', reason: 'bots-off' }
    }
    if (input.isHidden(home)) {
      return { section: 'none', reason: 'bot-hidden' }
    }
    return { section: 'bots', entryKey: home.entryKey, hostDown: input.isHostDown(home.hostId) }
  }
  // Bots off or Hide bot workspaces off: the worker's project lists it, as any workspace.
  if (!input.botsEnabled || !input.hideBotCreatedWorkspaces) {
    return { section: 'projects' }
  }
  const worker = ownerOfWorker(input.getWorkerOwners(), workspaceId, hostId)
  if (!worker) {
    return { section: 'projects' }
  }
  const owner = input.owners.find((candidate) => candidate.entryKey === worker.entryKey)
  if (!owner || input.isHidden(owner)) {
    return { section: 'none', reason: 'bot-hidden' }
  }
  return {
    section: 'bots',
    entryKey: owner.entryKey,
    worker: { id: workspaceId, hostId, identity: worker.identity, ancestors: worker.ancestors },
    hostDown: input.isHostDown(owner.hostId)
  }
}

type SidebarRevealTargetInputs = SidebarWorkspaceOwnerInputs & {
  activeView: string
  /** The open workspace's sidebar id (`getActiveSidebarWorkspaceId`). */
  activeWorkspaceId: string | null
  activeHostId: ExecutionHostId | null
  frontTab: { contentType: string; entityId?: string | null } | null
  /** The open workspace is archived. */
  activeIsArchived: boolean
}

/** What "Reveal current" points at, in order: the view, the workspace, its owner, its front tab. */
export function resolveSidebarRevealTarget(input: SidebarRevealTargetInputs): SidebarRevealTarget {
  if (input.activeView !== 'terminal') {
    return { section: 'none', reason: 'full-page-view' }
  }
  const workspaceId = input.activeWorkspaceId
  if (!workspaceId) {
    return { section: 'none', reason: 'no-workspace' }
  }
  const owner = resolveSidebarWorkspaceOwner(input, workspaceId, input.activeHostId)
  if (owner.section === 'none') {
    return owner
  }
  if (input.activeIsArchived) {
    return { section: 'none', reason: 'archived' }
  }
  if (owner.section === 'projects') {
    return { section: 'projects', worktreeId: workspaceId, executionHostId: input.activeHostId }
  }
  const tab = input.frontTab
  // A bot's chat is a tab of its home; a group's rooms are its own row.
  const chatId =
    !owner.worker &&
    tab?.contentType === 'agent-session' &&
    tab.entityId &&
    input.owners.find((candidate) => candidate.entryKey === owner.entryKey)?.kind === 'bot'
      ? tab.entityId
      : undefined
  return chatId ? { ...owner, chatId } : owner
}

/** A bot's worker line's own row key, by host identity: a rename names it, so the same worktree's
 *  card elsewhere at once (Send to agent's Projects row, a same-id twin on another host) stays put. */
export function botWorkerLineRowKey(identity: string): string {
  return `bot-line:${identity}`
}

/** A stable string for a target, to tell whether what is in front moved. */
export function sidebarRevealTargetKey(target: SidebarRevealTarget): string {
  switch (target.section) {
    case 'projects':
      return `projects:${target.executionHostId ?? ''}:${target.worktreeId}`
    case 'none':
      return `none:${target.reason}`
    case 'bots':
      return `bots:${target.entryKey}:${target.chatId ?? ''}:${target.worker ? `${target.worker.hostId ?? ''}|${target.worker.id}` : ''}:${target.hostDown ? 'down' : 'up'}`
  }
}
