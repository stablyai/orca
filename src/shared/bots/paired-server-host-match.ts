// Which of this app's agent hosts a paired server's agents can reach: each host keeps its own pairings,
// so a server is matched across hosts by its host key, never by one host's environment id.
import type { ExecutionHostId } from '../execution-host/execution-host'
import type { PairedServerListItem } from '../rpc-contract/paired-server-asks-params'

/** What one agent host says about itself: its installation id and the servers it is paired to. */
export type PairedServerHostRead = {
  installationId: string | null
  servers: readonly PairedServerListItem[]
}

/** The host key of the server at `environmentId` in `host`'s pairings, once known to send asks; a
 *  server not probed yet counts as one that can't. */
export function pairedServerKeyOf(
  host: PairedServerHostRead | undefined,
  environmentId: string
): string | null {
  const server = host?.servers.find((entry) => entry.environmentId === environmentId)
  return server?.supported === true ? server.serverKey : null
}

/** The agent hosts, other than the server's own, that are paired to the server with `serverKey`,
 *  each with the installation id its agents are addressed by from that server. */
export function hostsPairedToServer<HostKey extends string = ExecutionHostId>(
  reads: ReadonlyMap<HostKey, PairedServerHostRead>,
  serverKey: string,
  serverHostId: HostKey
): ReadonlyMap<HostKey, string> {
  const hosts = new Map<HostKey, string>()
  for (const [hostId, read] of reads) {
    if (hostId === serverHostId || !read.installationId) {
      continue
    }
    if (read.servers.some((entry) => entry.serverKey === serverKey && entry.supported === true)) {
      hosts.set(hostId, read.installationId)
    }
  }
  return hosts
}

/** The agent host whose installation id is `installationId`; null when no listed host is. */
export function hostWithInstallation<HostKey extends string = ExecutionHostId>(
  reads: ReadonlyMap<HostKey, PairedServerHostRead>,
  installationId: string
): HostKey | null {
  for (const [hostId, read] of reads) {
    if (read.installationId === installationId) {
      return hostId
    }
  }
  return null
}
