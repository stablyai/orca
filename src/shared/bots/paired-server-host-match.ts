// Matches paired servers across hosts by host key, never by one host's environment id.
import type { ExecutionHostId } from '../execution-host/execution-host'
import type { PairedServerListItem } from '../rpc-contract/paired-server-asks-params'

export type PairedServerHostRead = {
  installationId: string | null
  servers: readonly PairedServerListItem[]
}

export const pairedServerKeyOf = (
  host: PairedServerHostRead | undefined,
  environmentId: string
): string | null => {
  const s = host?.servers.find((e) => e.environmentId === environmentId)
  return s?.supported === true ? s.serverKey : null
}

export const hostsPairedToServer = <HostKey extends string = ExecutionHostId>(
  reads: ReadonlyMap<HostKey, PairedServerHostRead>,
  serverKey: string,
  serverHostId: HostKey
): ReadonlyMap<HostKey, string> =>
  new Map(
    [...reads].flatMap(([id, r]) =>
      id !== serverHostId &&
      r.installationId &&
      r.servers.some((e) => e.serverKey === serverKey && e.supported === true)
        ? [[id, r.installationId] as const]
        : []
    )
  )

export const hostWithInstallation = <HostKey extends string = ExecutionHostId>(
  reads: ReadonlyMap<HostKey, PairedServerHostRead>,
  installationId: string
): HostKey | null => [...reads].find(([, r]) => r.installationId === installationId)?.[0] ?? null
