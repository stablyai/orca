/** Coordinator-held leases on paired worker servers. The coordinator dials its servers, so the lease lives
 *  here and each answered probe renews it. Silence alone only makes a lease suspect: lost needs evidence
 *  that the server is gone (an environment evidence provider, or the user), so a network cut never
 *  re-places work that is still running. */
/** away: down on purpose (asleep, suspended, leaving for a while): leases suspended, never lost by silence.
 *  left: removed from the fleet by the owner; it runs no work. */
export type FederationServerLeaseState = 'live' | 'suspect' | 'away' | 'left' | 'lost'

/** Why a host counts as away: the owner said so, its pool suspended it, it is a laptop gone quiet, or it
 *  announced it before going. */
export type FederationAwayReason = 'owner' | 'pool_suspended' | 'laptop_silent' | 'notice'

/** restarted: the server answers as a new incarnation and no longer runs this worker (resume in place).
 *  lost: its server or the pod incarnation that ran it is gone. */
export type FederationDispatchLeaseState = 'live' | 'suspect' | 'restarted' | 'lost'

export type FederationDispatchKind = 'federated' | 'remote_owned'

/** Lost needs authority: an evidence provider that saw the server gone, or the user. */
export type FederationLostReason = 'evidence_gone' | 'user_confirmed' | 'away_ttl'

/** A pairing change the user made or must look at; never lost by itself, since the old server may still run. */
export type FederationServerCondition = 'peer_changed' | 'unpaired'

/** What an environment evidence provider says about a server it can see, e.g. its pod. gone means it
 *  cannot come back with its state: its volume is gone, or its node is confirmed off and fenced. A pod
 *  its controller will recreate on the same volume, or a server suspended on purpose, is present. */
export type FederationLeaseEvidence = {
  verdict: 'gone' | 'present' | 'unknown'
  /** Free-form provider facts (pod UID, phase, node, taint); ids only, never secrets. */
  facts?: Record<string, string>
  observedAt: string
}

export type FederationServerLease = {
  environmentId: string
  environmentName: string | null
  state: FederationServerLeaseState
  /** The runtime incarnation that last answered. */
  runtimeId: string | null
  /** The host or container incarnation that last answered; a change means its terminals are gone. */
  hostIncarnation: string | null
  lastSeenAt: string | null
  suspectSince: string | null
  lostAt: string | null
  lostReason: FederationLostReason | null
  condition: FederationServerCondition | null
  awaySince: string | null
  awayReason: FederationAwayReason | null
  /** The owner said this host may go away (e.g. a laptop about to close): silence then means away. */
  awayExpected: boolean
  /** Work the host froze after waking and still holds for this Orca's answer (wakeAnswer). */
  wakeHolds: { dispatchId: string; wokeAt: string }[]
  /** It answers but paused its work: it lost the credential gateway (live, not suspect; nothing to move). */
  gatewayPaused: boolean
  /** Probed now (it runs this Orca's work); false means state and lastSeenAt are as last seen. */
  watched?: boolean
  evidence: FederationLeaseEvidence | null
}

/** resumed: relaunched in place after a restart; the lease goes back to live and watches again. */
export type FederationLeaseResolution =
  | { kind: 'replaced'; replacementDispatchId: string; at: string }
  | { kind: 'resumed'; at: string }
  /** Held by one mover: only the same operationId may settle it as replaced or abandoned. */
  | { kind: 'moving'; operationId: string; at: string }
  | { kind: 'abandoned'; at: string }

export type FederationDispatchLease = {
  dispatchId: string
  runId: string | null
  taskId: string | null
  environmentId: string
  environmentName: string | null
  kind: FederationDispatchKind
  /** The remote run link, for a remote-owned dispatch. */
  conversationId: string | null
  worktreeId: string | null
  agent: string | null
  state: FederationDispatchLeaseState
  /** The server's runtime incarnation that last answered for it. */
  runtimeId: string | null
  /** The host incarnation it was last seen running under. */
  hostIncarnation: string | null
  lastSeenAt: string | null
  changedAt: string
  reason:
    | FederationLostReason
    | 'pool_pod_recreated'
    | 'server_restarted'
    | 'server_resumed'
    | 'server_silent'
    | 'peer_changed'
    | null
  resolution: FederationLeaseResolution | null
  evidence: FederationLeaseEvidence | null
}

export type FederationLeaseEvent =
  /** dispatchIds: its unresolved work, which stays put; the Run is told how to call the host lost. */
  | { kind: 'server_suspect'; lease: FederationServerLease; dispatchIds: string[] }
  | { kind: 'server_lost'; lease: FederationServerLease; dispatchIds: string[] }
  | { kind: 'server_recovered'; lease: FederationServerLease }
  /** dispatchIds: its work, which may move now (owner policy for a sleeping host); the zombie rule covers a wake. */
  | { kind: 'server_away'; lease: FederationServerLease; dispatchIds: string[] }
  | { kind: 'server_left'; lease: FederationServerLease }
  /** The host woke and froze this work: answer each with orchestration.wakeAnswer (go | superseded). */
  | { kind: 'server_woke'; lease: FederationServerLease; dispatchIds: string[] }
  | { kind: 'server_restarted'; lease: FederationServerLease; previousRuntimeId: string }
  | { kind: 'dispatch_restarted'; lease: FederationDispatchLease }
  | { kind: 'dispatch_lost'; lease: FederationDispatchLease }
  /** Answered again before anyone resolved it: cancel a re-place in flight. */
  | { kind: 'dispatch_recovered'; lease: FederationDispatchLease }
  /** Answered again after it was resolved as replaced: the old copy still runs and must be stopped. */
  | { kind: 'dispatch_zombie_seen'; lease: FederationDispatchLease }

export type FederationLeaseList = {
  servers: FederationServerLease[]
  dispatches: FederationDispatchLease[]
}
