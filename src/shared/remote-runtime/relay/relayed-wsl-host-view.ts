import type { MobileRelayHostRelay } from './mobile-relay-hosts-contract'

/** A paired machine's own WSL host, or an SSH host it shares, as this client lists it
 *  (relayed-wsl-host-id.ts). */
export type RelayedWslHostView = {
  /** Its environment id on this client: relayed through `pairedEnvironmentId`. */
  environmentId: string
  pairedEnvironmentId: string
  pairedName: string
  /** The label the paired machine gives it. */
  label: string
  /** Its distro; an SSH host's label. */
  distro: string
  /** For an SSH host the paired machine shares: its SSH target there. Absent for a WSL host. */
  sshTargetId?: string
  /** This client also lists the paired machine's SSH targets as its own rows, as a browser does,
   *  so that target's row and this one are the same machine. */
  sshTargetListedHere?: true
  /** Whether the paired machine can relay to it now. */
  relay: MobileRelayHostRelay
  /** Stopped on the paired machine: only that machine starts it, never this client. */
  stopped?: true
  /** Its Orca predates relayed clients: update it on the machine it runs on to open it here. */
  needsUpdate?: true
  /** Its machine's Orca stopped it idle: a person's call here wakes it, and nothing automatic
   *  (a stream, a bot read) may, so it is followed only once a list says it is awake again. */
  idle?: true
  /** The server's store identity as its machine verified it; matches a direct pairing of it. */
  installationId?: string
  /** The process serving it as its machine last verified; keeps two copies of one store apart. */
  runtimeId?: string
}

/** One paired machine that vouched for the relay, and its WSL hosts; null when its list failed,
 *  so the window keeps what it last read there rather than dropping it. */
export type RelayedWslHostMachine = {
  pairedEnvironmentId: string
  hosts: RelayedWslHostView[] | null
}
