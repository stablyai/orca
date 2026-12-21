// Shared cross-host `@` bot mention routing, disambiguation, token formatting, and host badge derivation.
import type { Bot } from '../bot-types'
import {
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../execution-host/execution-host'
import { botClientMentionToken, botMentionToken } from './bot-mention-context'

export const botMentionServer = (hostId: ExecutionHostId): string | null => {
  const host = parseExecutionHostId(hostId)
  return host?.kind === 'runtime' ? host.environmentId : null
}

export const botMentionServerHost = toRuntimeExecutionHostId

export function resolveBotMentionTargetHost<K extends string>(
  activeHost: K | null,
  clientHosts: ReadonlyMap<K, string>,
  mention: { server?: string; client?: string },
  hostForServer: (server: string) => K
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
