// Matches paired servers across hosts by host key, never by one host's environment id.
import type { ExecutionHostId } from '../../execution-host/execution-host'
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
