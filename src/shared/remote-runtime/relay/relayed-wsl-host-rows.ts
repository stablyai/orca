// The WSL hosts one paired machine's `mobileRelay.hosts.list` answer names as its own, and the SSH
// hosts it shares. Read by the desktop window's catalog, the browser client and `orca host list`,
// so all list the same hosts under the same ids.
import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { parseExecutionHostId } from '../../execution-host/execution-host'
import { toRelayedWslHostEnvironmentId } from './relayed-wsl-host-id'
import type { RelayedWslHostView } from './relayed-wsl-host-view'

// The paired machine's answer is untrusted: only well-formed WSL and SSH rows are kept.
const RelayHostRowSchema = lazyZodSchema(() =>
  z.object({
    hostId: z.string().min(1).max(1024),
    label: z.string().max(512),
    relay: z.enum(['ready', 'update-needed', 'unavailable']),
    stoppedOnDesktop: z.literal(true).optional(),
    // Identity for folding a copy this client also pairs directly; an ill-formed one is dropped.
    installationId: z.string().min(1).max(256).optional().catch(undefined),
    runtimeId: z.string().min(1).max(256).optional().catch(undefined),
    ssh: z
      .object({
        targetId: z.string().min(1).max(256),
        clientsNeedUpdate: z.literal(true).optional()
      })
      .optional(),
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

/** The rows one paired machine's answer names as its own WSL hosts or the SSH hosts it shares. */
export function relayedWslHostsFrom(
  paired: { id: string; name: string },
  result: unknown,
  /** This client shows the paired machine's SSH targets as its own rows, as a browser does. */
  listsItsSshTargets = false
): RelayedWslHostView[] {
  const hosts = RelayHostsListSchema.safeParse(result).data?.hosts ?? []
  return hosts.flatMap((raw) => {
    const row = RelayHostRowSchema.safeParse(raw).data
    const host = parseExecutionHostId(row?.hostId)
    const distro = row?.wsl?.distro ?? (row?.ssh ? row.label : undefined)
    if (!row || !distro || host?.kind !== 'runtime') {
      return []
    }
    const ssh = row.wsl ? undefined : row.ssh
    return [
      {
        environmentId: toRelayedWslHostEnvironmentId({
          pairedEnvironmentId: paired.id,
          hostEnvironmentId: host.environmentId,
          ...(ssh ? { kind: 'ssh' as const } : {})
        }),
        pairedEnvironmentId: paired.id,
        pairedName: paired.name,
        label: row.label,
        distro,
        ...(ssh ? { sshTargetId: ssh.targetId } : {}),
        ...(ssh && listsItsSshTargets ? { sshTargetListedHere: true as const } : {}),
        relay: row.relay,
        ...(row.stoppedOnDesktop ? { stopped: true as const } : {}),
        ...((row.wsl ?? ssh)?.clientsNeedUpdate ? { needsUpdate: true as const } : {}),
        ...(row.wsl?.idle ? { idle: true as const } : {}),
        ...(row.installationId ? { installationId: row.installationId } : {}),
        ...(row.runtimeId ? { runtimeId: row.runtimeId } : {})
      }
    ]
  })
}
