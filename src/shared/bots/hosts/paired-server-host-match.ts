// Matches paired servers across hosts by host key, never by one host's environment id.
import { toRuntimeExecutionHostId, type ExecutionHostId } from '../../execution-host/execution-host'
import { parseRelayedWslHostEnvironmentId } from '../../remote-runtime/relay/relayed-wsl-host-id'
import { isWslOrcadEnvironmentId } from '../../remote-runtime/wsl-hosts/wsl-host-environment-id'
import type { PairedServerListItem } from '../../rpc-contract/paired-server-asks-params'

export type PairedServerHostRead = {
  installationId: string | null
  servers: readonly PairedServerListItem[]
}

const EMPTY_CLIENTS: ReadonlyMap<string, string> = new Map()

function emptyClients<HostKey extends string>(): ReadonlyMap<HostKey, string> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: EMPTY_CLIENTS is an unmutated empty ReadonlyMap, so its key type is vacuous for any HostKey.
  return EMPTY_CLIENTS as ReadonlyMap<HostKey, string>
}

export const pairedServerKeyOf = (
  host: PairedServerHostRead | undefined,
  environmentId: string
): string | null => {
  const s = host?.servers.find((e) => e.environmentId === environmentId)
  return s?.supported === true ? s.serverKey : null
}

export function hostsPairedToServer<HostKey extends string = ExecutionHostId>(
  reads: ReadonlyMap<HostKey, PairedServerHostRead>,
  serverKey: string,
  serverHostId: HostKey
): ReadonlyMap<HostKey, string> {
  let matched: Map<HostKey, string> | undefined
  for (const [id, r] of reads) {
    if (
      id !== serverHostId &&
      r.installationId &&
      r.servers.some((e) => e.serverKey === serverKey && e.supported === true)
    ) {
      matched ??= new Map<HostKey, string>()
      matched.set(id, r.installationId)
    }
  }
  return matched ?? emptyClients<HostKey>()
}

export function hostWithInstallation<HostKey extends string = ExecutionHostId>(
  reads: ReadonlyMap<HostKey, PairedServerHostRead>,
  installationId: string
): HostKey | null {
  for (const [id, r] of reads) {
    if (r.installationId === installationId) {
      return id
    }
  }
  return null
}

/** Resolves hosts paired to a server via the local host's environment pairing or a direct server key. */
export function resolvePairedServerClients<HostKey extends string = ExecutionHostId>(p: {
  reads: ReadonlyMap<HostKey, PairedServerHostRead>
  serverHostId: HostKey
  localHostId: HostKey
  environmentId: string | null
  directServerKey?: string | null
}): ReadonlyMap<HostKey, string> {
  const serverKey = p.environmentId
    ? pairedServerKeyOf(p.reads.get(p.localHostId), p.environmentId)
    : (p.directServerKey ?? null)
  return serverKey ? hostsPairedToServer(p.reads, serverKey, p.serverHostId) : emptyClients()
}

/** Other servers `serverHost` is paired to outbound, mapped from Desktop's host id to `serverHost`'s
 *  own environment id for `--on <server>`. Excludes shared agents, WSL hosts, self, and duplicate keys,
 *  preferring a connected Desktop alias in `preferredDesktopHostIds` before falling back to earlier aliases. */
export function outboundServersOfHost(
  local: PairedServerHostRead | undefined,
  serverHost: PairedServerHostRead | undefined,
  serverHostId: ExecutionHostId,
  preferredDesktopHostIds?: ReadonlySet<ExecutionHostId>
): ReadonlyMap<ExecutionHostId, string> {
  if (!local || !serverHost) {
    return emptyClients<ExecutionHostId>()
  }
  const selfKey =
    local.servers
      .find((entry) => toRuntimeExecutionHostId(entry.environmentId) === serverHostId)
      ?.serverKey?.trim() || null
  const outboundByKey = new Map<string, string>()
  for (const entry of serverHost.servers) {
    const key = entry.serverKey?.trim() ?? ''
    if (
      !key ||
      !entry.environmentId ||
      entry.sharedAgentName ||
      parseRelayedWslHostEnvironmentId(entry.environmentId) !== null ||
      isWslOrcadEnvironmentId(entry.environmentId)
    ) {
      continue
    }
    if (!outboundByKey.has(key)) {
      outboundByKey.set(key, entry.environmentId)
    }
  }
  if (outboundByKey.size === 0) {
    return emptyClients<ExecutionHostId>()
  }
  const candidates: {
    key: string
    desktopHostId: ExecutionHostId
    remoteEnvironmentId: string
  }[] = []
  for (const entry of local.servers) {
    const key = entry.serverKey?.trim() ?? ''
    if (
      !key ||
      !entry.environmentId ||
      entry.sharedAgentName ||
      parseRelayedWslHostEnvironmentId(entry.environmentId) !== null ||
      (selfKey !== null && key === selfKey)
    ) {
      continue
    }
    const desktopHostId = toRuntimeExecutionHostId(entry.environmentId)
    if (desktopHostId === serverHostId) {
      continue
    }
    const remoteEnvironmentId = outboundByKey.get(key)
    if (remoteEnvironmentId) {
      candidates.push({ key, desktopHostId, remoteEnvironmentId })
    }
  }
  const outbound = new Map<ExecutionHostId, string>()
  const seenKeys = new Set<string>()
  const seenRemoteEnvIds = new Set<string>()
  const select = (onlyPreferred: boolean): void => {
    for (const candidate of candidates) {
      if (onlyPreferred && !preferredDesktopHostIds?.has(candidate.desktopHostId)) {
        continue
      }
      if (seenKeys.has(candidate.key) || seenRemoteEnvIds.has(candidate.remoteEnvironmentId)) {
        continue
      }
      seenKeys.add(candidate.key)
      seenRemoteEnvIds.add(candidate.remoteEnvironmentId)
      outbound.set(candidate.desktopHostId, candidate.remoteEnvironmentId)
    }
  }
  if (preferredDesktopHostIds && preferredDesktopHostIds.size > 0) {
    select(true)
  }
  select(false)
  return outbound.size > 0 ? outbound : emptyClients<ExecutionHostId>()
}

/** Filters `outboundServers` to peers confirmed not to have an inbound pairing back to `serverHostId`,
 *  preventing server-form `--on` tokens while a peer's inbound read is pending, incomplete, offline,
 *  or paired back to `serverHostId` (preserving `@client:` approval holds). */
export function verifiedOneWayOutboundServers(p: {
  outboundServers: ReadonlyMap<ExecutionHostId, string>
  reads: ReadonlyMap<ExecutionHostId, PairedServerHostRead>
  localHostId: ExecutionHostId
  serverHostId: ExecutionHostId
  incompleteHosts?: ReadonlySet<ExecutionHostId>
}): ReadonlyMap<ExecutionHostId, string> {
  if (p.outboundServers.size === 0) {
    return emptyClients<ExecutionHostId>()
  }
  const selfEntry = p.reads
    .get(p.localHostId)
    ?.servers.find((entry) => toRuntimeExecutionHostId(entry.environmentId) === p.serverHostId)
  if (!selfEntry) {
    return emptyClients<ExecutionHostId>()
  }
  // An older server cannot send `--on-client` asks, so no peer can route via `@client:`.
  if (selfEntry.supported === false) {
    return p.outboundServers
  }
  const selfKey = selfEntry.supported === true ? (selfEntry.serverKey?.trim() ?? '') : ''
  if (!selfKey) {
    return emptyClients<ExecutionHostId>()
  }
  const verified = new Map<ExecutionHostId, string>()
  for (const [desktopHostId, remoteEnvironmentId] of p.outboundServers) {
    const peerRead = p.reads.get(desktopHostId)
    if (!peerRead || p.incompleteHosts?.has(desktopHostId)) {
      continue
    }
    const unverifiedOrInbound = peerRead.servers.some((entry) => {
      if (entry.sharedAgentName || entry.supported === false) {
        return false
      }
      const key = entry.serverKey?.trim() ?? ''
      return key === '' || key === selfKey
    })
    if (!unverifiedOrInbound) {
      verified.set(desktopHostId, remoteEnvironmentId)
    }
  }
  return verified.size > 0 ? verified : emptyClients<ExecutionHostId>()
}

const NO_UNRESOLVED_PROBE_HOSTS: readonly ExecutionHostId[] = []

/** Hosts whose pairing snapshots are missing (while live), have an unsettled `supported: null`
 *  probe, an unreadable pairing key (`serverKey: null`), or a failed `servers` read blocking
 *  outbound verification. */
export function unresolvedOutboundProbeHosts(p: {
  outboundServers: ReadonlyMap<ExecutionHostId, string>
  reads: ReadonlyMap<ExecutionHostId, PairedServerHostRead>
  localHostId: ExecutionHostId
  serverHostId: ExecutionHostId
  incompleteHosts?: ReadonlySet<ExecutionHostId>
  liveHosts?: ReadonlySet<ExecutionHostId>
}): readonly ExecutionHostId[] {
  const missingBase: ExecutionHostId[] = []
  if (
    p.liveHosts?.has(p.localHostId) &&
    (!p.reads.has(p.localHostId) || p.incompleteHosts?.has(p.localHostId))
  ) {
    missingBase.push(p.localHostId)
  }
  if (
    p.liveHosts?.has(p.serverHostId) &&
    (!p.reads.has(p.serverHostId) || p.incompleteHosts?.has(p.serverHostId))
  ) {
    missingBase.push(p.serverHostId)
  }
  if (missingBase.length > 0) {
    return missingBase
  }
  if (p.outboundServers.size === 0) {
    return NO_UNRESOLVED_PROBE_HOSTS
  }
  if (p.incompleteHosts?.has(p.localHostId)) {
    return [p.localHostId]
  }
  const selfEntry = p.reads
    .get(p.localHostId)
    ?.servers.find((entry) => toRuntimeExecutionHostId(entry.environmentId) === p.serverHostId)
  if (!selfEntry || selfEntry.supported === false) {
    return NO_UNRESOLVED_PROBE_HOSTS
  }
  const selfKey = selfEntry.serverKey?.trim() ?? ''
  if (selfEntry.supported === null || selfKey === '') {
    return [p.localHostId]
  }
  const unresolved: ExecutionHostId[] = []
  for (const desktopHostId of p.outboundServers.keys()) {
    if (p.incompleteHosts?.has(desktopHostId)) {
      unresolved.push(desktopHostId)
      continue
    }
    const peerRead = p.reads.get(desktopHostId)
    if (!peerRead) {
      if (p.liveHosts?.has(desktopHostId)) {
        unresolved.push(desktopHostId)
      }
      continue
    }
    const hasUnresolvedRow = peerRead.servers.some((entry) => {
      if (entry.sharedAgentName || entry.supported === false) {
        return false
      }
      const key = entry.serverKey?.trim() ?? ''
      return key === '' || (key === selfKey && entry.supported === null)
    })
    if (hasUnresolvedRow) {
      unresolved.push(desktopHostId)
    }
  }
  return unresolved.length > 0 ? unresolved : NO_UNRESOLVED_PROBE_HOSTS
}
