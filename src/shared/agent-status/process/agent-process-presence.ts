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

export const MAX_PRIOR_OWNER_SESSIONS = 16

/** The agent that owns a pane, from its first hook until it ends; the process when a hook proved it. */
export type AgentProcessPresence = {
  agent: AgentType
  process?: AgentProcessIdentity
  /** Provider session that claimed the pane; later turns of the owner reuse it. */
  session?: string
  /** Earlier sessions owned by this process-less owner across /clear (most recent first). */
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
  const ended = 'ended' in value && value.ended === true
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
    !ended &&
    session &&
    value.agent !== 'hermes' &&
    value.agent !== 'antigravity' &&
    'priorSessions' in value
      ? readPriorOwnerSessions(value.priorSessions, session)
      : undefined
  return {
    agent: value.agent,
    ...(process ? { process } : {}),
    ...(session ? { session } : {}),
    ...(priorSessions ? { priorSessions } : {}),
    ...(ended ? { ended: true as const } : {}),
    ...(ended && 'resumeKept' in value && value.resumeKept === true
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

function readPriorOwnerSessions(
  value: unknown,
  currentSession: string | undefined
): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined
  }
  const seen = new Set<string>()
  const out: string[] = []
  for (const entry of value) {
    if (
      typeof entry !== 'string' ||
      entry.trim().length === 0 ||
      entry.length > 256 ||
      entry === currentSession ||
      seen.has(entry)
    ) {
      continue
    }
    seen.add(entry)
    out.push(entry)
    if (out.length === MAX_PRIOR_OWNER_SESSIONS) {
      break
    }
  }
  return out.length > 0 ? out : undefined
}

export function withRotatedOwnedSession(
  owner: AgentProcessPresence,
  nextSession: string
): AgentProcessPresence {
  const priorSessions: string[] = []
  for (const candidate of [owner.session, ...(owner.priorSessions ?? [])]) {
    if (!candidate || candidate === nextSession || priorSessions.includes(candidate)) {
      continue
    }
    priorSessions.push(candidate)
    if (priorSessions.length === MAX_PRIOR_OWNER_SESSIONS) {
      break
    }
  }
  const { priorSessions: _oldPrior, ...rest } = owner
  return {
    ...rest,
    session: nextSession,
    ...(priorSessions.length > 0 ? { priorSessions } : {})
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

/** The same live process is never another owner; without a process identity, compare providers. */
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
    (incoming.process
      ? !isSameAgentProcess(presence.process, incoming.process)
      : presence.agent !== incoming.agent)
  )
}

const NON_RETURN_HOOK_EVENTS = new Set([
  'SubagentStart',
  'SubagentStop',
  'TeammateIdle',
  'SessionEnd'
])

// Matches CLAUDE_PLUGIN_TOOL_USE_ID_PREFIX in agent-hook-listener without introducing a layer cycle.
const CLAUDE_PLUGIN_TOOL_USE_ID_PREFIX = 'toolu_plugin_'

function isMainSessionPriorOwnerReturn(args: {
  hookEventName?: string
  toolAgentId?: string
  teammateName?: string
  toolUseId?: string
  pluginOriginToolRequest?: boolean
}): boolean {
  const eventName = args.hookEventName?.trim()
  return Boolean(
    eventName &&
    !args.toolAgentId &&
    !args.teammateName &&
    !args.pluginOriginToolRequest &&
    !args.toolUseId?.startsWith(CLAUDE_PLUGIN_TOOL_USE_ID_PREFIX) &&
    !NON_RETURN_HOOK_EVENTS.has(eventName)
  )
}

export function transitionProcesslessOwnerSession(args: {
  owner: AgentProcessPresence
  incomingAgent: AgentType | undefined
  incomingSession: string | undefined
  incomingProcess: AgentProcessIdentity | undefined
  incomingFallback?: boolean
  remote: boolean
  separateAdmission: boolean
  continuesOwnerSession: boolean
  replacedSession: string | undefined
  hookEventName?: string
  toolAgentId?: string
  teammateName?: string
  toolUseId?: string
  pluginOriginToolRequest?: boolean
}): AgentProcessPresence | undefined {
  const { owner, incomingSession: nextSession } = args
  if (
    owner.process ||
    owner.ended ||
    !nextSession ||
    owner.session === undefined ||
    nextSession === owner.session ||
    owner.agent !== args.incomingAgent ||
    args.separateAdmission ||
    (args.remote && args.incomingProcess && !args.incomingFallback)
  ) {
    return undefined
  }
  const continuesOwned = args.continuesOwnerSession && args.replacedSession === owner.session
  const returnsToPrior =
    Boolean(owner.priorSessions?.includes(nextSession)) && isMainSessionPriorOwnerReturn(args)
  return continuesOwned || returnsToPrior ? withRotatedOwnedSession(owner, nextSession) : undefined
}
