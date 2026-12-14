import type { MobileRelayHostRelay } from './mobile-relay-hosts-contract'

/** A paired machine's own WSL host as this client lists it (relayed-wsl-host-id.ts). */
export type RelayedWslHostView = {
  /** Its environment id on this client: relayed through `pairedEnvironmentId`. */
  environmentId: string
  pairedEnvironmentId: string
  pairedName: string
  /** The label the paired machine gives it. */
  label: string
  distro: string
  /** Whether the paired machine can relay to it now. */
  relay: MobileRelayHostRelay
  /** Stopped on the paired machine: only that machine starts it, never this client. */
  stopped?: true
  /** Its Orca predates relayed clients: update it on the machine it runs on to open it here. */
  needsUpdate?: true
  /** Its machine's Orca stopped it idle: a person's call here wakes it, and nothing automatic
   *  (a stream, a bot read) may, so it is followed only once a list says it is awake again. */
  idle?: true
  /** The running server its machine last verified, used to pair it with a direct pairing of it. */
  runtimeId?: string
}

/** One paired machine that vouched for the relay, and its WSL hosts; null when its list failed,
 *  so the window keeps what it last read there rather than dropping it. */
export type RelayedWslHostMachine = {
  pairedEnvironmentId: string
  hosts: RelayedWslHostView[] | null
}
