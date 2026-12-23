import { AGENT_TYPE_MAX_LENGTH } from '../contracts/agent-status-field-normalization'
import type { AgentType } from '../contracts/agent-status-types'
import { extractAgentProviderSession } from '../../agent-session/lifecycle/agent-session-resume'

export type AgentProcessIdentity = {
  pid: number
  platform: 'darwin' | 'linux' | 'win32'
  startTime: string
}

const MAX_OWNER_PRIOR_SESSIONS = 16

/** The agent that owns a pane, from its first hook until it ends; the process when a hook proved it. */
export type AgentProcessPresence = {
  agent: AgentType
  process?: AgentProcessIdentity
  /** Provider session that claimed the pane; later turns of the owner reuse it. */
  session?: string
  /** Earlier sessions owned by a process-less pane owner before /clear or /resume switches. */
  priorSessions?: readonly string[]
  ended?: true
  /** Ended by no user (a signal, a power-off), so the pane's saved resume stays. Saved. */
  resumeKept?: true
  /** This host verifies process ownership before accepting a different provider. */
  sessionOwner?: true
  /** Positive host observation of suspension, distinct from an unavailable process read. */
  suspended?: true
  /** Recorded into an empty pane without proof that the process is the pane's own job; a
   *  proved root replaces it. Saved; older builds drop it and keep main's captured owner. */
  fallback?: true
  /** A relay's echo of the pane-root binding its desktop issued for this proved owner; volatile,
   *  so the shared decoder never reads it and nothing saves it. */
  paneRoot?: string
}

export type AgentProcessVerdict = 'live' | 'unverifiable' | 'exited'

export function readAgentProcessIdentity(value: unknown): AgentProcessIdentity | undefined {
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value)
    } catch {
      return undefined
    }
  }
  if (!value || typeof value !== 'object') {
    return undefined
  }
  if (!('pid' in value) || !('platform' in value) || !('startTime' in value)) {
    return undefined
  }
  const { pid, platform, startTime } = value
  if (
    typeof pid !== 'number' ||
    !Number.isSafeInteger(pid) ||
    pid <= 1 ||
    pid > 0xffffffff ||
    (platform !== 'darwin' && platform !== 'linux' && platform !== 'win32') ||
    typeof startTime !== 'string' ||
    startTime.length === 0 ||
    startTime.length > 160
  ) {
    return undefined
  }
  return { pid, platform, startTime }
}

// Only installed Claude and Antigravity commands capture the agent process before the managed shell.
export function readHookAgentProcess(
  source: string,
  value: unknown
): AgentProcessIdentity | undefined {
  return source === 'claude' || source === 'antigravity'
    ? readAgentProcessIdentity(value)
    : undefined
}

function readOwnerPriorSessions(
  value: unknown,
  currentSession: string | undefined
): string[] | undefined {
  if (!Array.isArray(value) || !currentSession) {
    return undefined
  }
  const unique: string[] = []
  const seen = new Set<string>([currentSession])
  for (const entry of value) {
    if (typeof entry !== 'string' || entry.length === 0 || entry.length > 256 || seen.has(entry)) {
      continue
    }
    seen.add(entry)
    unique.push(entry)
  }
  const bounded = unique.slice(-MAX_OWNER_PRIOR_SESSIONS)
  return bounded.length > 0 ? bounded : undefined
}

export function readAgentProcessPresence(
  value: unknown,
  options?: { allowPriorSessions?: boolean }
): AgentProcessPresence | undefined {
  if (
    !value ||
    typeof value !== 'object' ||
    !('agent' in value) ||
    typeof value.agent !== 'string' ||
    !value.agent ||
    value.agent.length > AGENT_TYPE_MAX_LENGTH
  ) {
    return undefined
  }
  const process = 'process' in value ? readAgentProcessIdentity(value.process) : undefined
  const session =
    value.agent === 'hermes' || value.agent === 'antigravity'
      ? extractAgentProviderSession(value.agent, {
          session_id: 'session' in value ? value.session : undefined,
          conversationId: 'session' in value ? value.session : undefined
        })?.id
      : 'session' in value && typeof value.session === 'string' && value.session.length <= 256
        ? value.session
        : undefined
  const priorSessions =
    options?.allowPriorSessions === true &&
    !process &&
    value.agent !== 'hermes' &&
    value.agent !== 'antigravity'
      ? readOwnerPriorSessions('priorSessions' in value ? value.priorSessions : undefined, session)
      : undefined
  return {
    agent: value.agent,
    ...(process ? { process } : {}),
    ...(session ? { session } : {}),
    ...(priorSessions ? { priorSessions } : {}),
    ...('ended' in value && value.ended === true ? { ended: true as const } : {}),
    ...('ended' in value &&
    value.ended === true &&
    'resumeKept' in value &&
    value.resumeKept === true
      ? { resumeKept: true as const }
      : {}),
    ...('sessionOwner' in value && value.sessionOwner === true
      ? { sessionOwner: true as const }
      : {}),
    ...('suspended' in value && value.suspended === true ? { suspended: true as const } : {}),
    ...(process && 'fallback' in value && value.fallback === true
      ? { fallback: true as const }
      : {})
  }
}

export function hasOwnedAgentSession(
  presence: AgentProcessPresence | undefined,
  sessionId: string | undefined
): boolean {
  if (!presence || !sessionId) {
    return false
  }
  return presence.session === sessionId || (presence.priorSessions?.includes(sessionId) ?? false)
}

const NON_MAIN_PRIOR_RETURN_EVENTS: ReadonlySet<string> = new Set([
  'SubagentStart',
  'SubagentStop',
  'TeammateIdle',
  'SessionEnd'
])

/** Only main-session hooks may rotate a process-less owner back to an earlier owned session. */
export function isMainSessionPriorOwnerReturn(incoming: {
  hookEventName?: string
  toolAgentId?: string
  teammateName?: string
}): boolean {
  return (
    !incoming.toolAgentId &&
    !incoming.teammateName &&
    (incoming.hookEventName === undefined ||
      !NON_MAIN_PRIOR_RETURN_EVENTS.has(incoming.hookEventName))
  )
}

/** Moves a process-less owner to `nextSession` while keeping its earlier owned sessions bounded. */
export function withOwnedAgentSession(
  owner: AgentProcessPresence,
  nextSession: string
): AgentProcessPresence {
  if (owner.session === nextSession) {
    return owner
  }
  const prior = [
    ...(owner.priorSessions?.filter((id) => id !== nextSession && id !== owner.session) ?? []),
    ...(owner.session ? [owner.session] : [])
  ].slice(-MAX_OWNER_PRIOR_SESSIONS)
  const { priorSessions: _priorSessions, ...rest } = owner
  return {
    ...rest,
    session: nextSession,
    ...(prior.length > 0 ? { priorSessions: prior } : {})
  }
}

/** Advances or rotates a process-less owner across /clear and main-session returns without adopting a process. */
export function transitionProcesslessOwnerSession(args: {
  owner: AgentProcessPresence
  incomingAgent: string | undefined
  incomingSession: string | undefined
  continuesOwnerSession: boolean
  replacedSession: string | undefined
  hasRelayedProcess: boolean
  isMainSessionEvent: boolean
}): AgentProcessPresence | undefined {
  const { owner, incomingSession } = args
  if (
    owner.process ||
    owner.agent !== args.incomingAgent ||
    !owner.session ||
    !incomingSession ||
    incomingSession === owner.session
  ) {
    return undefined
  }
  const canContinue =
    args.continuesOwnerSession &&
    !args.hasRelayedProcess &&
    hasOwnedAgentSession(owner, args.replacedSession)
  const canReturn =
    args.isMainSessionEvent && (owner.priorSessions?.includes(incomingSession) ?? false)
  return canContinue || canReturn ? withOwnedAgentSession(owner, incomingSession) : undefined
}

/** The binding a relay echoed on its proved owner, read only at the relay's ingest boundary. */
export function readAgentPaneRootBinding(value: unknown): string | undefined {
  return value &&
    typeof value === 'object' &&
    'paneRoot' in value &&
    typeof value.paneRoot === 'string' &&
    value.paneRoot.length <= 256
    ? value.paneRoot
    : undefined
}

export function isSameAgentProcess(a: AgentProcessIdentity, b: AgentProcessIdentity): boolean {
  return a.pid === b.pid && a.platform === b.platform && a.startTime === b.startTime
}

/** A hook without a process identity can only be told apart from the owner by its provider. */
export function hasOtherAgentProcessOwner(
  presence: AgentProcessPresence | undefined,
  incoming: { agent: string; process?: AgentProcessIdentity }
): boolean {
  return Boolean(
    presence?.process &&
    presence.sessionOwner &&
    !presence.ended &&
    !presence.suspended &&
    presence.agent !== 'unknown' &&
    (presence.agent !== incoming.agent ||
      (incoming.process && !isSameAgentProcess(presence.process, incoming.process)))
  )
}
