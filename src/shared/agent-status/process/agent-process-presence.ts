import { AGENT_TYPE_MAX_LENGTH } from '../contracts/agent-status-field-normalization'
import type { AgentType } from '../contracts/agent-status-types'
import { extractAgentProviderSession } from '../../agent-session/lifecycle/agent-session-resume'

export type AgentProcessIdentity = {
  pid: number
  platform: 'darwin' | 'linux' | 'win32'
  startTime: string
  /** Linux PID namespace (`pid:[inode]`) the hook reported `pid` from; never recorded. */
  pidNamespace?: string
}

/** The agent that owns a pane, from its first hook until it ends; the process when a hook proved it. */
export type AgentProcessPresence = {
  agent: AgentType
  process?: AgentProcessIdentity
  /** Provider session that claimed the pane; later turns of the owner reuse it. */
  session?: string
  /** Earlier sessions a process-less Claude owner can resume after /clear, newest first. */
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
  const pidNamespace = 'pidNamespace' in value ? value.pidNamespace : undefined
  return typeof pidNamespace === 'string' && /^pid:\[\d{1,20}\]$/.test(pidNamespace)
    ? { pid, platform, startTime, pidNamespace }
    : { pid, platform, startTime }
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

const MAX_PRIOR_OWNER_SESSIONS = 32

function readPriorOwnerSessions(value: unknown, activeSession: string): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined
  }
  const prior = new Set<string>()
  for (const entry of value) {
    if (
      typeof entry !== 'string' ||
      entry === activeSession ||
      entry.length > 256 ||
      !entry.trim()
    ) {
      continue
    }
    prior.add(entry)
    if (prior.size >= MAX_PRIOR_OWNER_SESSIONS) {
      break
    }
  }
  return prior.size ? [...prior] : undefined
}

export function hasAgentPresenceSession(
  presence: AgentProcessPresence | undefined,
  session: string | undefined
): boolean {
  if (!presence?.session || !session) {
    return false
  }
  return (
    presence.session === session ||
    (presence.agent === 'claude' &&
      !presence.process &&
      presence.priorSessions?.includes(session) === true)
  )
}

export function advanceProcesslessOwnerSession(
  owner: AgentProcessPresence,
  nextSession: string
): AgentProcessPresence {
  const { priorSessions: previous, ...kept } = owner
  if (owner.agent !== 'claude') {
    return { ...kept, session: nextSession }
  }
  const priorSessions = readPriorOwnerSessions([owner.session, ...(previous ?? [])], nextSession)
  return { ...kept, session: nextSession, ...(priorSessions ? { priorSessions } : {}) }
}

export function endAgentPresence(owner: AgentProcessPresence): AgentProcessPresence {
  const { priorSessions: _priorSessions, ...presence } = owner
  return { ...presence, ended: true }
}

export function readAgentProcessPresence(value: unknown): AgentProcessPresence | undefined {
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
  const ended = 'ended' in value && value.ended === true
  const priorSessions =
    value.agent === 'claude' && !process && !ended && session && 'priorSessions' in value
      ? readPriorOwnerSessions(value.priorSessions, session)
      : undefined
  return {
    agent: value.agent,
    ...(process ? { process } : {}),
    ...(session ? { session } : {}),
    ...(priorSessions ? { priorSessions } : {}),
    ...(ended ? { ended: true } : {}),
    ...(ended && 'resumeKept' in value && value.resumeKept === true ? { resumeKept: true } : {}),
    ...('sessionOwner' in value && value.sessionOwner === true
      ? { sessionOwner: true as const }
      : {}),
    ...('suspended' in value && value.suspended === true ? { suspended: true as const } : {}),
    ...(process && 'fallback' in value && value.fallback === true
      ? { fallback: true as const }
      : {})
  }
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
