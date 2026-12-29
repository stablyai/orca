// The bots on the servers a paired server is itself paired to, for a window that reaches only that
// server (a paired web window): one hop, read through it.
import type { BotRosterEntry } from '../bot-roster'
import type { ExecutionHostId } from '../execution-host/execution-host'

export const PAIRED_SERVER_BOTS_METHOD = 'bots.pairedServers'

/** One of a server's paired servers; `bots` is null when the server couldn't read it now. */
export type PairedServerBots = {
  environmentId: string
  name: string
  /** The paired server's running process, which names the same server under any pairing; null when unread. */
  runtimeId: string | null
  bots: BotRosterEntry[] | null
}

/** A server's answer: its own process id, so a client can tell a pairing back to it. */
export type PairedServerBotsAnswer = { runtimeId: string; servers: PairedServerBots[] }

export type PairedServerBotsView = PairedServerBots & {
  /** The listed server the read went through. */
  viaHostId: ExecutionHostId
  key: string
}

/**
 * The peers to list from each listed server's answer. A peer that is a listed server itself (A
 * paired to B paired to A, or a server paired to itself) is left out, as is a peer already listed
 * through another server, so circular pairings never list a server or its bots twice.
 */
export function pairedServerBotsToShow(
  reads: readonly { hostId: ExecutionHostId; answer: PairedServerBotsAnswer }[]
): PairedServerBotsView[] {
  const listed = new Set(reads.map(({ answer }) => answer.runtimeId))
  const seen = new Set<string>()
  const shown: PairedServerBotsView[] = []
  for (const { hostId, answer } of reads) {
    for (const server of answer.servers) {
      if (server.runtimeId !== null && listed.has(server.runtimeId)) {
        continue
      }
      const key = server.runtimeId ?? `${hostId}\u0000${server.environmentId}`
      if (seen.has(key)) {
        continue
      }
      seen.add(key)
      const ids = new Set<string>()
      const bots = server.bots?.filter((bot) => !ids.has(bot.id) && ids.add(bot.id)) ?? null
      shown.push({ ...server, bots, viaHostId: hostId, key })
    }
  }
  return shown
}
