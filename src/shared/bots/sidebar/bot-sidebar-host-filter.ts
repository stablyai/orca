import { LOCAL_EXECUTION_HOST_ID, type ExecutionHostId } from '../../execution-host/execution-host'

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

/** The computers Hosts lists: each running a bot, and this one once another does, so that one can be hidden. */
export function botSidebarListedHostIds(
  running: Iterable<ExecutionHostId>,
  // False in a paired web window, which never lists this computer's bots.
  listsLocalBots: boolean
): Set<ExecutionHostId> {
  const listed = new Set(running)
  if (listsLocalBots && [...listed].some((hostId) => hostId !== LOCAL_EXECUTION_HOST_ID)) {
    listed.add(LOCAL_EXECUTION_HOST_ID)
  }
  return listed
}

/** The host picker's options that Hosts lists; a merged row counts by any id it stands for. */
export function botSidebarHostOptions<
  H extends { id: ExecutionHostId; aliasHostIds?: readonly ExecutionHostId[] }
>(
  hosts: readonly H[],
  entries: readonly HostedEntry[],
  isShared: SharedHostCheck,
  listsLocalBots: boolean
): H[] {
  const running = entries.map(entryHostId).filter((hostId) => !isShared(hostId))
  const listed = botSidebarListedHostIds(running, listsLocalBots)
  return hosts.filter(
    (host) => listed.has(host.id) || (host.aliasHostIds ?? []).some((id) => listed.has(id))
  )
}

/** Hosts shows once it lists two computers, and stays while it filters so it can be undone. */
export function shouldShowBotHostFilter(
  botHostRowCount: number,
  visibleHostIds: readonly ExecutionHostId[] | null
): boolean {
  return visibleHostIds !== null || botHostRowCount >= 2
}
