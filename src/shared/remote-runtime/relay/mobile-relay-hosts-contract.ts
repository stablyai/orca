import * as z from 'zod'
import type {
  ExecutionHostHealth,
  ExecutionHostVmState
} from '../../execution-host/execution-host-health'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import type { RuntimeHostBlockedReason } from '../host-status/runtime-host-status'

// Why: both are answered by the paired desktop itself; the phone lists servers the desktop shows.
export const MOBILE_RELAY_HOSTS_LIST_METHOD = 'mobileRelay.hosts.list'
export const MOBILE_RELAY_HOST_WORKTREES_METHOD = 'mobileRelay.hosts.worktrees'
export const MOBILE_RELAY_HOSTS_UNWATCH_ROWS_METHOD = 'mobileRelay.hosts.unwatchRows'

/** Whether the desktop can relay the phone to this server now; `update-needed` is the server's build. */
export type MobileRelayHostRelay = 'ready' | 'update-needed' | 'unavailable'

export type MobileRelayHost = {
  hostId: `runtime:${string}`
  label: string
  health: ExecutionHostHealth
  relay: MobileRelayHostRelay
  /** Why `health` is `blocked`; without it (older desktops), phones say "Update needed". */
  blockedReason?: RuntimeHostBlockedReason
  /** This desktop's own WSL host, confirmed stopped: a phone never starts it, only the desktop. */
  stoppedOnDesktop?: true
  /** This desktop's own WSL host, not connected there and not known stopped; older phones show "Connecting". */
  unavailableOnDesktop?: true
  /** The server's store identity as the desktop verified it; cross-store records name it. */
  installationId?: string
  /** The server process the desktop last verified, new on every start. Only Home reads it (picking relayed
   *  hosts and hiding copies the phone pairs directly), to keep copies of one store apart; it never goes into
   *  params or fences. */
  runtimeId?: string
  /** The server publishes worktreeRowsChanged, so phones hear its row changes as relayHostRowsChanged. */
  rowChanges?: true
  /** The desktop drops cached empty chat icons when a relayed VM sleeps. */
  sleepAwareEmptyChats?: true
  /** This desktop runs the server over SSH, so its update is the desktop's managedServer.update. */
  managedOverSsh?: true
  /** Recipe VM lifecycle when the server is not answering; older phones fall back to `health`. */
  vmState?: ExecutionHostVmState
  /** An SSH host this computer shares with paired desktop/web clients, by its SSH target here. */
  ssh?: {
    targetId: string
    /** Its server predates relayed desktop/web clients on SSH hosts; connecting it updates it. */
    clientsNeedUpdate?: true
  }
  /** This desktop's own WSL host, by its distro. Paired desktop/web clients reach it too. */
  wsl?: {
    distro: string
    /** Its Orca predates relayed desktop/web clients: they can't open it until it updates. */
    clientsNeedUpdate?: true
    /** Orca stopped it idle: a person's own call wakes it, so clients follow it automatically
     *  (streams, bot reads) only once it is awake again. */
    idle?: true
  }
}

export type MobileRelayHostsListResult = { hosts: MobileRelayHost[] }

// Strip unknown read hints. Phones still gate snapshot fields for older desktops.
export const MobileRelayHostWorktreesParamsSchema = lazyZodSchema(() =>
  z.object({
    hostId: z.string().min(1).max(1024),
    afterSnapshotId: z.string().min(1).max(128).nullable().optional(),
    acceptRowDelta: z.literal(true).optional(),
    // Sent only to desktops advertising MOBILE_RELAY_HOST_ROWS_TOO_LARGE_RUNTIME_CAPABILITY.
    retryTooLarge: z.literal(true).optional()
  })
)

/** One of a server's own `worktree.ps` rows (RuntimeWorktreePsSummary), carrying the server's host id. */
export type MobileRelayServerWorktreeRow = Record<string, unknown> & {
  hostId: `runtime:${string}`
  /** The desktop calls this row another client's; the phone applies the shared filter value. */
  desktopOtherClient?: true
  /** The workspace runs on an environment this desktop created from a recipe; deleting it can destroy that. */
  recipeEnvironment?: { name: string; destroys: boolean }
}

/** The server's own `worktree.ps` rows as the desktop last fetched them, refreshed when the server answers. */
/** coarseActivity: a snapshot poll. retryTooLarge: read a server marked too large once more. */
export type RelayHostWorktreesOptions = { coarseActivity?: true; retryTooLarge?: true }

export function catalogRuntimeId(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 && value.length <= 128 ? value : undefined
}

export type MobileRelayHostWorktreesResult = {
  worktrees: MobileRelayServerWorktreeRow[] | null
  /** Process that supplied this snapshot. The outer RPC envelope names the relaying desktop. */
  relayRuntimeId?: string
  /** The server's rows no longer fit one reply; the desktop stops reading them until its epoch changes. */
  tooLarge?: true
}
