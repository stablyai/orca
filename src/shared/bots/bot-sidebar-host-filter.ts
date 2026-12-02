import type { ExecutionHostId } from '../execution-host/execution-host'

type HostedEntry =
  | { kind: 'bot'; bot: { hostId: ExecutionHostId } }
  | { kind: 'group'; group: { hostId: ExecutionHostId } }

function entryHostId(entry: HostedEntry): ExecutionHostId {
  return entry.kind === 'bot' ? entry.bot.hostId : entry.group.hostId
}

/** Whether the Bots section's Hosts filter lists this computer's rows; null picks every computer. */
export function botSidebarHostShown(
  hostId: ExecutionHostId,
  visibleHostIds: readonly ExecutionHostId[] | null
): boolean {
  return visibleHostIds === null || visibleHostIds.includes(hostId)
}

/** The Bots section's rows on the computers its Hosts filter picks. */
export function filterBotSidebarEntriesByHost<E extends HostedEntry>(
  entries: readonly E[],
  visibleHostIds: readonly ExecutionHostId[] | null
): readonly E[] {
  return visibleHostIds
    ? entries.filter((entry) => botSidebarHostShown(entryHostId(entry), visibleHostIds))
    : entries
}

/** Hosts shows once bots run on two computers, and stays while it filters so it can be undone. */
export function shouldShowBotHostFilter(
  entries: readonly HostedEntry[],
  visibleHostIds: readonly ExecutionHostId[] | null
): boolean {
  return visibleHostIds !== null || new Set(entries.map(entryHostId)).size >= 2
}
