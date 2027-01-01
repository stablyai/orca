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
 *  own environment id for `--on <server>`. Excludes shared agents, WSL hosts, self, and duplicate keys. */
export function outboundServersOfHost(
  local: PairedServerHostRead | undefined,
  serverHost: PairedServerHostRead | undefined,
  serverHostId: ExecutionHostId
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
  const outbound = new Map<ExecutionHostId, string>()
  const seenKeys = new Set<string>()
  const seenRemoteEnvIds = new Set<string>()
  for (const entry of local.servers) {
    const key = entry.serverKey?.trim() ?? ''
    if (
      !key ||
      !entry.environmentId ||
      entry.sharedAgentName ||
      parseRelayedWslHostEnvironmentId(entry.environmentId) !== null ||
      (selfKey !== null && key === selfKey) ||
      seenKeys.has(key)
    ) {
      continue
    }
    const desktopHostId = toRuntimeExecutionHostId(entry.environmentId)
    if (desktopHostId === serverHostId) {
      continue
    }
    const remoteEnvironmentId = outboundByKey.get(key)
    if (remoteEnvironmentId && !seenRemoteEnvIds.has(remoteEnvironmentId)) {
      seenKeys.add(key)
      seenRemoteEnvIds.add(remoteEnvironmentId)
      outbound.set(desktopHostId, remoteEnvironmentId)
    }
  }
  return outbound.size > 0 ? outbound : emptyClients<ExecutionHostId>()
}
