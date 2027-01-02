// Shared cross-host `@` bot mention routing, disambiguation, token formatting, and host badge derivation.
import type { Bot } from '../../bot-types'
import {
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../execution-host/execution-host'
import { botClientMentionToken, botMentionToken } from '../turns/bot-mention-context'

export const botMentionServer = (hostId: ExecutionHostId): string | null => {
  const host = parseExecutionHostId(hostId)
  return host?.kind === 'runtime' ? host.environmentId : null
}

export const botMentionServerHost = toRuntimeExecutionHostId

export function resolveBotMentionTargetHost<K extends string>(
  activeHost: K | null,
  clientHosts: ReadonlyMap<K, string>,
  mention: { server?: string; client?: string },
  hostForServer: (server: string) => K | null
): K | null {
  if (mention.client) {
    for (const [host, inst] of clientHosts) {
      if (inst === mention.client) {
        return host
      }
    }
    return null
  }
  return mention.server ? hostForServer(mention.server) : activeHost
}

export const crossHostBotMentionToken = (
  bot: Pick<Bot, 'id' | 'name'>,
  target?: { server?: string; client?: string }
): string =>
  target?.client
    ? botClientMentionToken(bot, target.client)
    : botMentionToken(bot, undefined, target?.server)

export const deriveBotMentionHostBadge = (p: {
  isRemoteHost: boolean
  hostLabel: string | null | undefined
  hostOffline?: boolean
}): { label: string; offline: boolean } | null =>
  p.isRemoteHost && p.hostLabel ? { label: p.hostLabel, offline: Boolean(p.hostOffline) } : null

const EMPTY_COLLIDING_NAMES: ReadonlySet<string> = new Set()

const normalizeBotMentionName = (name: string): string => name.trim().toLowerCase()

/** Normalized display names shared by bots on two or more distinct hosts. O(N) once per list change. */
export function collidingBotMentionNames(
  bots: Iterable<{ name: string; hostKey: string }>
): ReadonlySet<string> {
  const firstHostByName = new Map<string, string>()
  let colliding: Set<string> | undefined
  for (const bot of bots) {
    const normalized = normalizeBotMentionName(bot.name)
    if (!normalized) {
      continue
    }
    const seen = firstHostByName.get(normalized)
    if (seen === undefined) {
      firstHostByName.set(normalized, bot.hostKey)
    } else if (seen !== bot.hostKey) {
      colliding ??= new Set()
      colliding.add(normalized)
    }
  }
  return colliding ?? EMPTY_COLLIDING_NAMES
}

/** True when a remote mention chip should show and announce its host to disambiguate a name collision. */
export function shouldShowBotMentionChipHost(
  name: string,
  hasRemoteHost: boolean,
  collidingNames?: ReadonlySet<string>
): boolean {
  if (!hasRemoteHost || !collidingNames || collidingNames.size === 0) {
    return false
  }
  const normalized = normalizeBotMentionName(name)
  return normalized !== '' && collidingNames.has(normalized)
}

export type CrossHostMentionSource<K extends string> = {
  hostKey: K
  installationId?: string | null
  server?: string
  client?: string
  hostLabel: string
  offline: boolean
}

export function resolveCrossHostMentionSources<
  S extends CrossHostMentionSource<string>,
  C extends CrossHostMentionSource<string> = S
>(p: {
  activeHostKey: string
  activeInstallationId?: string | null
  serverSources: readonly S[]
  clientSources: readonly C[]
}): (S | C)[] {
  const hosts = new Set<string>([p.activeHostKey])
  const installs = new Set<string>(p.activeInstallationId ? [p.activeInstallationId] : [])
  return [...p.serverSources, ...p.clientSources].filter((s) => {
    if (hosts.has(s.hostKey) || (s.installationId && installs.has(s.installationId))) {
      return false
    }
    hosts.add(s.hostKey)
    if (s.installationId) {
      installs.add(s.installationId)
    }
    return true
  })
}

/** Places the chat's own bot first when chat picks are supported, omitting it otherwise, keeping peer order. */
export function orderActiveHostMentionBots<B extends { id: string }>(
  bots: readonly B[],
  selfBotId: string | null,
  includeOwn: boolean
): B[] {
  let own: B | undefined
  const others: B[] = []
  for (const bot of bots) {
    if (own === undefined && selfBotId !== null && bot.id === selfBotId) {
      own = bot
    } else {
      others.push(bot)
    }
  }
  return own !== undefined && includeOwn ? [own, ...others] : others
}

export type ScopedBotLookupSlice<B extends { id: string }> = {
  server?: string
  client?: string
  byId: ReadonlyMap<string, B>
}

/** O(1) pill lookup by `(id, server?, client?)` with strict scope isolation (never leaks across hosts). */
export function createScopedBotLookup<B extends { id: string }>(
  activeById: ReadonlyMap<string, B>,
  remoteSlices: readonly ScopedBotLookupSlice<B>[] = []
): (id: string, server?: string, client?: string) => B | undefined {
  const byServer = new Map<string, ReadonlyMap<string, B>>()
  const byClient = new Map<string, ReadonlyMap<string, B>>()
  for (const slice of remoteSlices) {
    if (slice.server && !byServer.has(slice.server)) {
      byServer.set(slice.server, slice.byId)
    }
    if (slice.client && !byClient.has(slice.client)) {
      byClient.set(slice.client, slice.byId)
    }
  }
  return (id, server, client) => {
    if (client) {
      return byClient.get(client)?.get(id)
    }
    if (server) {
      return byServer.get(server)?.get(id)
    }
    return activeById.get(id)
  }
}

/** Remote bots reachable from `activeHost`, filtered in one pass to avoid duplicates on bidirectional peers. */
export function selectRemoteMentionBots<B extends { hostId: ExecutionHostId }>(p: {
  bots: readonly B[]
  activeHost: ExecutionHostId | null
  localHostId: ExecutionHostId
  clientHosts: ReadonlyMap<ExecutionHostId, string>
  outboundServers: ReadonlyMap<ExecutionHostId, string>
}): B[] {
  if (p.activeHost === null) {
    return []
  }
  if (p.activeHost === p.localHostId) {
    return p.bots.filter((bot) => botMentionServer(bot.hostId) !== null)
  }
  if (p.clientHosts.size === 0 && p.outboundServers.size === 0) {
    return []
  }
  return p.bots.filter((bot) => p.clientHosts.has(bot.hostId) || p.outboundServers.has(bot.hostId))
}

/** Token routing target for mentioning a bot from `activeHost`; checks inbound `clientHosts` before
 *  `outboundServers` so bidirectional pairings preserve per-message approval holds. */
export function resolveCrossHostBotMentionTarget(p: {
  activeHost: ExecutionHostId | null
  localHostId: ExecutionHostId
  targetHostId: ExecutionHostId
  clientHosts: ReadonlyMap<ExecutionHostId, string>
  outboundServers: ReadonlyMap<ExecutionHostId, string>
}): { server?: string; client?: string } | null {
  if (p.targetHostId === p.activeHost) {
    return {}
  }
  const clientInstallation = p.clientHosts.get(p.targetHostId)
  if (clientInstallation) {
    return { client: clientInstallation }
  }
  const outboundServer = p.outboundServers.get(p.targetHostId)
  if (outboundServer) {
    return { server: outboundServer }
  }
  if (p.activeHost === p.localHostId) {
    return { server: botMentionServer(p.targetHostId) ?? undefined }
  }
  return null
}

/** Resolves the host a mention token names from `activeHost`, mapping `@<server>` tokens on paired-server
 *  chats through `outboundServers` so unmapped servers return `null` instead of falsely reading as missing. */
export function resolvePairedServerMentionHost(p: {
  activeHost: ExecutionHostId | null
  localHostId: ExecutionHostId
  clientHosts: ReadonlyMap<ExecutionHostId, string>
  outboundServers: ReadonlyMap<ExecutionHostId, string>
  mention: { server?: string; client?: string }
}): ExecutionHostId | null {
  return resolveBotMentionTargetHost(p.activeHost, p.clientHosts, p.mention, (server) => {
    if (p.activeHost === p.localHostId) {
      return botMentionServerHost(server)
    }
    for (const [host, environmentId] of p.outboundServers) {
      if (environmentId === server) {
        return host
      }
    }
    return null
  })
}
