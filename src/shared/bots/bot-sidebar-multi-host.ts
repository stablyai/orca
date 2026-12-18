import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../execution-host/execution-host'
import { parseRelayedWslHostEnvironmentId } from '../remote-runtime/relay/relayed-wsl-host-id'

/** Higher ranks win when the same bot is reachable through multiple routes: local > direct > relayed. */
export function botHostRouteRank(hostId: ExecutionHostId): number {
  if (hostId === LOCAL_EXECUTION_HOST_ID) {
    return 2
  }
  const parsed = parseExecutionHostId(hostId)
  if (
    parsed?.kind === 'runtime' &&
    parseRelayedWslHostEnvironmentId(parsed.environmentId) !== null
  ) {
    return 0
  }
  return 1
}

export type MultiHostBotIdentity = {
  readonly id: string
  readonly folderWorkspaceId: string
  readonly hostId: ExecutionHostId
}

/**
 * Deduplicates bots across local, direct paired, and relayed hosts by `(id, folderWorkspaceId)`.
 * When the same bot appears on two routes (for example both directly paired and relayed before
 * installationId reconciles), prefers a live route over an offline one and a more direct route.
 */
export function dedupeMultiHostBots<B extends MultiHostBotIdentity>(
  bots: readonly B[],
  isLive?: (hostId: ExecutionHostId) => boolean
): B[] {
  if (bots.length <= 1) {
    return [...bots]
  }
  const bestByKey = new Map<string, { bot: B; index: number; live: number; route: number }>()
  for (let index = 0; index < bots.length; index += 1) {
    const bot = bots[index]!
    const key = `${bot.id}\0${bot.folderWorkspaceId}`
    const live = isLive ? Number(isLive(bot.hostId)) : 1
    const route = botHostRouteRank(bot.hostId)
    const existing = bestByKey.get(key)
    if (!existing || live > existing.live || (live === existing.live && route > existing.route)) {
      bestByKey.set(key, { bot, index, live, route })
    }
  }
  if (bestByKey.size === bots.length) {
    return [...bots]
  }
  return [...bestByKey.values()]
    .sort((left, right) => left.index - right.index)
    .map(({ bot }) => bot)
}
