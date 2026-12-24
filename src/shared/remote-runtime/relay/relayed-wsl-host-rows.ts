// The WSL hosts one paired machine's `mobileRelay.hosts.list` answer names as its own. Read by the
// desktop window's catalog and by `orca host list`, so both list the same hosts under the same ids.
import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { parseExecutionHostId } from '../../execution-host/execution-host'
import { toRelayedWslHostEnvironmentId } from './relayed-wsl-host-id'
import type { RelayedWslHostView } from './relayed-wsl-host-view'

// The paired machine's answer is untrusted: only well-formed WSL rows are kept, the rest dropped.
const RelayHostRowSchema = lazyZodSchema(() =>
  z.object({
    hostId: z.string().min(1).max(1024),
    label: z.string().max(512),
    relay: z.enum(['ready', 'update-needed', 'unavailable']),
    stoppedOnDesktop: z.literal(true).optional(),
    // Identity for folding a copy this client also pairs directly; an ill-formed one is dropped.
    installationId: z.string().min(1).max(256).optional().catch(undefined),
    runtimeId: z.string().min(1).max(256).optional().catch(undefined),
    wsl: z
      .object({
        distro: z.string().min(1).max(255),
        clientsNeedUpdate: z.literal(true).optional(),
        idle: z.literal(true).optional()
      })
      .optional()
  })
)
const RelayHostsListSchema = lazyZodSchema(() => z.object({ hosts: z.array(z.unknown()) }))

/** The rows one paired machine's answer names as its own WSL hosts (and, when opted in, its
 *  paired remote servers, dropping any circular pairing back to the paired server or this host). */
export function relayedWslHostsFrom(
  paired: { id: string; name: string; runtimeId?: string | null },
  result: unknown,
  options?: {
    includePairedServers?: boolean
    ownRuntimeId?: string | null
    ownInstallationId?: string | null
  }
): RelayedWslHostView[] {
  const hosts = RelayHostsListSchema.safeParse(result).data?.hosts ?? []
  const includePairedServers = options?.includePairedServers === true
  return hosts.flatMap((raw) => {
    const row = RelayHostRowSchema.safeParse(raw).data
    const host = parseExecutionHostId(row?.hostId)
    if (!row || host?.kind !== 'runtime') {
      return []
    }
    if (!row.wsl && !includePairedServers) {
      return []
    }
    // Loop guard: never list a pairing back to the server that relayed it or to this own host.
    if (
      (row.runtimeId &&
        (row.runtimeId === paired.runtimeId || row.runtimeId === options?.ownRuntimeId)) ||
      (row.installationId &&
        options?.ownInstallationId &&
        row.installationId === options.ownInstallationId)
    ) {
      return []
    }
    return [
      {
        environmentId: toRelayedWslHostEnvironmentId({
          pairedEnvironmentId: paired.id,
          hostEnvironmentId: host.environmentId
        }),
        pairedEnvironmentId: paired.id,
        pairedName: paired.name,
        label: row.label,
        distro: row.wsl?.distro ?? '',
        ...(row.wsl ? {} : { pairedServer: true as const }),
        relay: row.relay,
        ...(row.stoppedOnDesktop ? { stopped: true as const } : {}),
        ...(row.wsl?.clientsNeedUpdate || row.relay === 'update-needed'
          ? { needsUpdate: true as const }
          : {}),
        ...(row.wsl?.idle ? { idle: true as const } : {}),
        ...(row.installationId ? { installationId: row.installationId } : {}),
        ...(row.runtimeId ? { runtimeId: row.runtimeId } : {})
      }
    ]
  })
}
