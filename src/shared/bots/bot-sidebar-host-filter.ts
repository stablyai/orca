import type { ExecutionHostId } from '../execution-host/execution-host'
import { withoutSharedBots, type BotSidebarView } from './bot-sidebar-view'

export type HostedEntry =
  | { kind: 'bot'; bot: { hostId: ExecutionHostId } }
  | { kind: 'group'; group: { hostId: ExecutionHostId } }

function entryHostId(entry: HostedEntry): ExecutionHostId {
  return entry.kind === 'bot' ? entry.bot.hostId : entry.group.hostId
}

/** A host running an agent someone shared with this account: Hosts never lists, counts or filters it. */
type SharedHostCheck = (hostId: ExecutionHostId) => boolean
const NONE_SHARED: SharedHostCheck = () => false

/** Whether the Bots section's Hosts filter lists this computer's rows; null picks every computer. */
export function botSidebarHostShown(
  hostId: ExecutionHostId,
  visibleHostIds: readonly ExecutionHostId[] | null,
  isShared: SharedHostCheck = NONE_SHARED
): boolean {
  return visibleHostIds === null || visibleHostIds.includes(hostId) || isShared(hostId)
}

/** The Bots section's rows on the computers its Hosts filter picks. */
export function filterBotSidebarEntriesByHost<E extends HostedEntry>(
  entries: readonly E[],
  visibleHostIds: readonly ExecutionHostId[] | null,
  isShared: SharedHostCheck = NONE_SHARED
): readonly E[] {
  return visibleHostIds
    ? entries.filter((entry) => botSidebarHostShown(entryHostId(entry), visibleHostIds, isShared))
    : entries
}

/** The Bots section's rows under both filters: Hosts never filters a shared agent's host, and
 *  Hide shared agents then drops shared bots alone. */
export function filterBotSidebarEntriesForHostsAndSharing<E extends HostedEntry>(
  entries: readonly E[],
  visibleHostIds: readonly ExecutionHostId[] | null,
  view: BotSidebarView,
  isShared: SharedHostCheck
): readonly E[] {
  return withoutSharedBots(
    filterBotSidebarEntriesByHost(entries, visibleHostIds, isShared),
    view,
    (entry) => entry.kind === 'bot' && isShared(entry.bot.hostId)
  )
}

/** The host picker's options that run at least one of the rows; a merged row counts by any id it stands for. */
export function botSidebarHostOptions<
  H extends { id: ExecutionHostId; aliasHostIds?: readonly ExecutionHostId[] }
>(
  hosts: readonly H[],
  entries: readonly HostedEntry[],
  isShared: SharedHostCheck = NONE_SHARED
): H[] {
  const running = new Set(entries.map(entryHostId).filter((hostId) => !isShared(hostId)))
  return hosts.filter(
    (host) => running.has(host.id) || (host.aliasHostIds ?? []).some((id) => running.has(id))
  )
}

/** Hosts shows once bots run on two computers, and stays while it filters so it can be undone. */
export function shouldShowBotHostFilter(
  botHostRowCount: number,
  visibleHostIds: readonly ExecutionHostId[] | null
): boolean {
  return visibleHostIds !== null || botHostRowCount >= 2
}
