// Single shared resolver for "which agent, which Home, which workspace":
// inside a teammate workspace (`person:`), projects that teammate's Home (`share.homeSessionId`)
// and never falls back to the owner's `chatSessionId`; outside, leaves behavior unchanged.
import type { Bot } from '../../bot-types'
import { botHome, botHomeStartedAt, type BotHomeOf } from '../chats/bot-home-of'
import { parseExecutionHostId, type ExecutionHostId } from '../../execution-host/execution-host'
import {
  isPersonWorkspaceKey,
  parsePersonWorkspaceKey,
  physicalWorkspaceOf,
  type PersonWorkspaceKey
} from '../../workspace/identity/person-workspace-key'
import {
  isTeammateViewOwner,
  teammateViewOwner
} from '../../workspace/identity/teammate-view-owner-name'
import { folderWorkspaceKey, parseWorkspaceKey } from '../../workspace/identity/workspace-scope'
import type { Tab } from '../../workspace-layout/tab-groups/tab-types'

export type WorkspaceAgentContext = {
  /** The agent as seen in this workspace (`chatSessionId` is this workspace's Home). */
  agent: Bot
  /** The workspace key tab activation and history target (`person:` in a teammate view, else `folder:`). */
  workspaceId: string
  /** The Home chat session id for this workspace (`share.homeSessionId` in `person:`, else `agent.chatSessionId`). */
  homeSessionId: string | null
  /** Whose Home this workspace is (`'owner'` outside `person:`, `{ accountId }` inside). */
  person: BotHomeOf
  /** True outside a viewed teammate workspace; false when viewing a teammate's workspace. */
  isOwnWorkspace: boolean
  /** The host that owns the agent catalog entry (used to refresh the catalog). */
  catalogHostId: ExecutionHostId
}

type HomeAgentInput = Pick<Bot, 'chatSessionId'> &
  Partial<Pick<Bot, 'id' | 'shares' | 'folderWorkspaceId'>>

type HostedAgentInput = Pick<Bot, 'folderWorkspaceId'> &
  Partial<Pick<Bot, 'id'>> & { hostId: ExecutionHostId }

type CatalogCache = {
  homes: Map<string, Bot>
  projected: Map<string, Bot>
}

// Each catalog snapshot is replaced on change; cache indexes and teammate projections per snapshot
// so repeated render lookups stay O(1) and preserve object identity.
const catalogCaches = new WeakMap<readonly Bot[], CatalogCache>()

function catalogCacheFor(agents: readonly Bot[]): CatalogCache {
  let cache = catalogCaches.get(agents)
  if (!cache) {
    const homes = new Map<string, Bot>()
    for (const agent of agents) {
      const home = folderWorkspaceKey(agent.folderWorkspaceId)
      // First wins, as a search from the start would: unqualified, and qualified by host.
      if (!homes.has(home)) {
        homes.set(home, agent)
      }
      const onHost = `${agent.hostId}\0${home}`
      if (!homes.has(onHost)) {
        homes.set(onHost, agent)
      }
    }
    cache = { homes, projected: new Map() }
    catalogCaches.set(agents, cache)
  }
  return cache
}

// The workspace's own view: it runs on whichever host holds the agent (this one on the owner's window,
// the shared host on a teammate's), so the view names the agent by its key, not by a host.
const VIEWED_ON_AGENT_HOST = 'viewed-on-agent-host'

/** Normalizes a tab's execution host against a teammate workspace: its own view host matches the
 *  agent on any host; another view host returns null. */
function catalogHostForTeammateWorkspace(
  workspaceId: PersonWorkspaceKey,
  hostId: ExecutionHostId | undefined
): ExecutionHostId | typeof VIEWED_ON_AGENT_HOST | undefined | null {
  if (!hostId) {
    return undefined
  }
  const parsed = parseExecutionHostId(hostId)
  if (parsed?.kind === 'runtime' && isTeammateViewOwner(parsed.environmentId)) {
    return parsed.environmentId === teammateViewOwner(workspaceId) ? VIEWED_ON_AGENT_HOST : null
  }
  return hostId
}

/** Whether `workspaceId` can belong to an agent (a folder workspace or a viewed teammate workspace in one). */
export function workspaceMayHaveAgent(workspaceId: string | null): boolean {
  return Boolean(
    workspaceId && parseWorkspaceKey(physicalWorkspaceOf(workspaceId))?.type === 'folder'
  )
}

/** The Home chat session id for `workspaceId`: a teammate's share Home inside `person:`, else the agent's own Home. */
export function workspaceHomeSessionId(
  agent: HomeAgentInput | null,
  workspaceId?: string | null
): string | null {
  if (agent === null) {
    return null
  }
  const person = workspaceId ? parsePersonWorkspaceKey(workspaceId) : null
  if (!person) {
    return agent.chatSessionId
  }
  if (agent.id !== undefined && agent.id !== person.botId) {
    return null
  }
  // Never fall back to the owner's `chatSessionId` on full/legacy agent records (even when `shares` is absent).
  // Narrow `{ chatSessionId }` projections without `folderWorkspaceId` or `shares` already hold the workspace's Home.
  if (agent.shares !== undefined || agent.folderWorkspaceId !== undefined) {
    return botHome(agent, { accountId: person.accountId })
  }
  return agent.chatSessionId
}

/** Whether a chat tab's workspace and execution host belong to `agent`. */
export function workspaceMatchesHostedChatTab(
  tab: Pick<Tab, 'worktreeId' | 'executionHostId'>,
  agent: HostedAgentInput
): boolean {
  if (isPersonWorkspaceKey(tab.worktreeId)) {
    const person = parsePersonWorkspaceKey(tab.worktreeId)
    if (!person) {
      return false
    }
    const normalizedHost = catalogHostForTeammateWorkspace(tab.worktreeId, tab.executionHostId)
    return (
      (normalizedHost === VIEWED_ON_AGENT_HOST || normalizedHost === agent.hostId) &&
      person.folderWorkspaceId === agent.folderWorkspaceId &&
      (agent.id === undefined || person.botId === agent.id)
    )
  }
  return (
    tab.executionHostId === agent.hostId &&
    tab.worktreeId === folderWorkspaceKey(agent.folderWorkspaceId)
  )
}

function findCatalogAgentForPerson(
  agents: readonly Bot[],
  cache: CatalogCache,
  workspaceId: PersonWorkspaceKey,
  hostId: ExecutionHostId | undefined
): Bot | null {
  const person = parsePersonWorkspaceKey(workspaceId)
  if (!person) {
    return null
  }
  const normalized = catalogHostForTeammateWorkspace(workspaceId, hostId)
  if (normalized === null) {
    return null
  }
  const lookupHost = normalized === VIEWED_ON_AGENT_HOST ? undefined : normalized
  const physical = folderWorkspaceKey(person.folderWorkspaceId)
  const indexed = cache.homes.get(lookupHost ? `${lookupHost}\0${physical}` : physical) ?? null
  if (indexed && indexed.id === person.botId) {
    return indexed
  }
  return (
    agents.find(
      (entry) =>
        entry.id === person.botId &&
        entry.folderWorkspaceId === person.folderWorkspaceId &&
        (!lookupHost || entry.hostId === lookupHost)
    ) ?? null
  )
}

function projectAgentForTeammate(
  cache: CatalogCache,
  workspaceId: PersonWorkspaceKey,
  base: Bot,
  accountId: string
): Bot {
  const cacheKey = `${base.hostId}\0${base.id}\0${workspaceId}`
  let projected = cache.projected.get(cacheKey)
  if (!projected) {
    const homeSessionId = botHome(base, { accountId })
    projected =
      base.chatSessionId === homeSessionId
        ? base
        : {
            ...base,
            unreadHomeResult: undefined,
            chatSessionId: homeSessionId,
            chatStartedAt: botHomeStartedAt(base, { accountId })
          }
    cache.projected.set(cacheKey, projected)
  }
  return projected
}

/** Resolves the agent, Home pointer, and workspace identity for `workspaceId` from `agents`. */
export function resolveWorkspaceAgent(
  agents: readonly Bot[],
  workspaceId: string | null,
  hostId?: ExecutionHostId
): WorkspaceAgentContext | null {
  if (!workspaceId || agents.length === 0) {
    return null
  }
  const cache = catalogCacheFor(agents)
  if (isPersonWorkspaceKey(workspaceId)) {
    const person = parsePersonWorkspaceKey(workspaceId)
    if (!person) {
      return null
    }
    const base = findCatalogAgentForPerson(agents, cache, workspaceId, hostId)
    if (!base) {
      return null
    }
    const agent = projectAgentForTeammate(cache, workspaceId, base, person.accountId)
    return {
      agent,
      workspaceId,
      homeSessionId: agent.chatSessionId,
      person: { accountId: person.accountId },
      isOwnWorkspace: false,
      catalogHostId: base.hostId
    }
  }
  const agent = cache.homes.get(hostId ? `${hostId}\0${workspaceId}` : workspaceId) ?? null
  if (!agent) {
    return null
  }
  return {
    agent,
    workspaceId: folderWorkspaceKey(agent.folderWorkspaceId),
    homeSessionId: agent.chatSessionId,
    person: 'owner',
    isOwnWorkspace: true,
    catalogHostId: agent.hostId
  }
}

/** Unwraps a teammate-view host to the bot's catalog host so cross-host checks stay exact. */
export function resolveTabSourceHostId(
  agents: readonly Bot[],
  workspaceId: string,
  hostId: ExecutionHostId
): ExecutionHostId {
  if (!isPersonWorkspaceKey(workspaceId)) {
    return hostId
  }
  const parsed = parseExecutionHostId(hostId)
  if (parsed?.kind === 'runtime' && isTeammateViewOwner(parsed.environmentId)) {
    return resolveWorkspaceAgent(agents, workspaceId, hostId)?.catalogHostId ?? hostId
  }
  return hostId
}

/** Resolves action context from an agent and the workspace the action was invoked in. */
export function resolveWorkspaceAgentForAction(
  agents: readonly Bot[],
  agent: Bot,
  workspaceId?: string | null
): WorkspaceAgentContext {
  if (workspaceId && isPersonWorkspaceKey(workspaceId)) {
    const resolved =
      resolveWorkspaceAgent(agents, workspaceId) ?? resolveWorkspaceAgent([agent], workspaceId)
    if (resolved) {
      return resolved
    }
    const person = parsePersonWorkspaceKey(workspaceId)!
    return {
      agent: agent.chatSessionId === null ? agent : { ...agent, chatSessionId: null },
      workspaceId,
      homeSessionId: null,
      person: { accountId: person.accountId },
      isOwnWorkspace: false,
      catalogHostId: agent.hostId
    }
  }
  return {
    agent,
    workspaceId: folderWorkspaceKey(agent.folderWorkspaceId),
    homeSessionId: agent.chatSessionId,
    person: 'owner',
    isOwnWorkspace: true,
    catalogHostId: agent.hostId
  }
}
