// Build SSH hook envelopes from parsed events/raw bodies; publication owns shedding and redelivery.
import type { AgentHookEventPayload } from '../../../shared/agent-hook-listener/listener-event'
import type {
  AgentHookRelayEnvelope,
  AgentHookSource
} from '../../../shared/agent-hook-listener/transport/agent-hook-relay'
import { hasSeparateHookSessionAdmission } from '../../../shared/agent-hook-listener/pane-provider-session'
import { pickHostTurnEnd } from '../../../shared/agent-status/contracts/agent-status-types'
import { carriedTurnEnd } from '../../../shared/agent-status/lifecycle/hook-lead-turn-state'

// Why: cap metadata to prevent a misbehaving CLI growing the cache unboundedly.
const MAX_HOOK_META_LEN = 64

export function buildRelayHookEnvelope(
  event: AgentHookEventPayload,
  source: AgentHookSource,
  env?: string,
  version?: string,
  options: {
    isReplay?: boolean
    continuesOwnerSession?: true
    continuesFromSession?: string
  } = {}
): AgentHookRelayEnvelope {
  return {
    source,
    ...(event.hostEvidenceObservedAt !== undefined
      ? { evidenceAgeMs: Math.max(0, Date.now() - event.hostEvidenceObservedAt) }
      : {}),
    agentPresence: hasSeparateHookSessionAdmission(source)
      ? {
          ...event.agentPresence,
          agent: source,
          session: event.statusAdmissionSession
        }
      : event.agentPresence,
    paneKey: event.paneKey,
    ...(event.endedByUser ? { endedByUser: true } : {}),
    ...(event.hostTurnRevision ? { hostTurnRevision: event.hostTurnRevision } : {}),
    ...(event.launchToken ? { launchToken: event.launchToken } : {}),
    tabId: event.tabId,
    worktreeId: event.worktreeId,
    connectionId: null,
    hasExplicitPrompt: event.hasExplicitPrompt,
    promptInteractionKey: event.promptInteractionKey,
    hookEventName: event.hookEventName,
    providerPromptId: event.providerPromptId,
    grokPromptBoundary: event.grokPromptBoundary,
    ...(event.opensTurn ? { opensTurn: true } : {}),
    ...(options.continuesOwnerSession && options.isReplay !== true
      ? {
          continuesOwnerSession: true,
          ...(options.continuesFromSession
            ? { continuesFromSession: options.continuesFromSession }
            : {})
        }
      : {}),
    compactTrigger: event.compactTrigger,
    toolUseId: event.toolUseId,
    // A live batch end carries the requests it resolved; replays attach retained history separately.
    ...(event.hookEventName === 'PostToolBatch' && event.claudeSettledRequests
      ? { claudeSettledRequests: event.claudeSettledRequests }
      : {}),
    toolAgentId: event.toolAgentId,
    teammateName: event.teammateName,
    toolAgentType: event.toolAgentType,
    claudeRunningNonAgentTask: event.claudeRunningNonAgentTask,
    ...(event.providerSession ? { providerSession: event.providerSession } : {}),
    ...(event.providerSessionOnly ? { providerSessionOnly: true } : {}),
    ...(event.restatesClientRow ? { restatesClientRow: true } : {}),
    isReplay: options.isReplay === true ? true : undefined,
    ...pickHostTurnEnd(event),
    ...(event.turnEndCarried === true || carriedTurnEnd(event.hostTurn)
      ? { turnEndCarried: true }
      : {}),
    env,
    version,
    payload: event.payload
  }
}

export function hookBodyEnv(body: unknown): string | undefined {
  if (typeof body !== 'object' || body === null) {
    return undefined
  }
  const v = (body as Record<string, unknown>).env
  if (typeof v !== 'string' || v.length === 0 || v.length > MAX_HOOK_META_LEN) {
    return undefined
  }
  return v
}

export function hookBodyVersion(body: unknown): string | undefined {
  if (typeof body !== 'object' || body === null) {
    return undefined
  }
  const v = (body as Record<string, unknown>).version
  if (typeof v !== 'string' || v.length === 0 || v.length > MAX_HOOK_META_LEN) {
    return undefined
  }
  return v
}
