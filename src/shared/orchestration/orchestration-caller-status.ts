/** Host-resolved Orca session identity comes from the injected environment, never flags. Terminal agents lack it;
 * orca status --json publishes it as caller. */
export type OrchestrationCallerSession = {
  orcaSessionId: string
  live: boolean
}

/** The host refused the session this process names, so it cannot act as it right now. */
export type OrchestrationCallerRefusal = {
  live: false
  refusal: { code: string; message: string }
}

/** Absent for non-session callers, unreachable runtimes or hosts predating orchestration.callerShow. */
export type CliStatusCaller = OrchestrationCallerSession | OrchestrationCallerRefusal

/** `null`: the caller is not an Orca session. */
export type OrchestrationCallerShowResult = {
  caller: OrchestrationCallerSession | null
  /** True when this Orca verified the calling terminal agent's launch. Absent from older Orcas. */
  terminal?: boolean
}

/** `orchestration.sessionAddress`: a session's Orca session ID, its `/clear` root's. */
export type OrchestrationSessionAddressResult = { orcaSessionId: string }

/** `orchestration.sessionActiveRuns`: the Runs with open work a chat coordinates, newest first, and
 *  what chats on its host call the CLI (`orca-ide` on Linux desktops). */
export type OrchestrationSessionActiveRunsResult = { runIds: string[]; cliCommand: string }

/** Where a party is now: a chat at its `/clear` lineage's live session, or a terminal. */
export type OrchestrationPartyLocation =
  | { kind: 'chat'; sessionId: string; worktreeId: string }
  /** `environmentId`: the paired server whose handle it is, as the answering host names that server. */
  | { kind: 'terminal'; handle: string; environmentId?: string; peerFingerprint?: string }

/** `orchestration.partyLocation`: a null location is a party this host does not find. `lost` says
 *  it proved that party gone, and what it was; absent, the host cannot tell (one it does not run). */
export type OrchestrationPartyLocationResult = {
  location: OrchestrationPartyLocation | null
  lost?: 'chat' | 'terminal'
  /** With a null location: the paired server (environment ID) this host started the party on,
   *  which alone knows where it runs now. */
  pairedServer?: string
  /** Host-independent peer key fingerprint for `pairedServer`, so another client can resolve it. */
  pairedServerFingerprint?: string
  /** Execution-host checkout identity verdict for the dispatch/worktree; avoids renderer clock guessing. */
  checkoutIdentity?: 'exact' | 'replaced' | 'gone' | 'ambiguous'
  /** Durable execution-host worktree instanceId when recorded, forwarded to final reveal/resume checks. */
  worktreeInstanceId?: string
}
