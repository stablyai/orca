import { statusHarnessOf } from '#shared/agent-status/contracts/agent-status-types'
import { previewHookPresence } from '#shared/agent-hook-listener/presence/agent-hook-presence-transition'
import {
  hasOtherAgentProcessOwner,
  isSameAgentProcess
} from '#shared/agent-status/process/agent-process-presence'
import {
  readHookProcessEvidence,
  restateHookRoot
} from '#shared/agent-hook-listener/presence/agent-hook-owner-presence'
import type { HookRootAcquisition } from '#shared/agent-hook-listener/presence/hook-root-attempts'
import type { HookRootEvidenceReader } from '#shared/agent-hook-listener/presence/hook-process-root-evidence'
import { sameAgentStatusTerminalOwner } from '#shared/agent-status/identity/agent-status-terminal-owner'
import { cacheRelayLegacyAgentStatus } from '#shared/agent-status/transport/agent-status-legacy-relay-cache'
import type { HookListenerState } from '#shared/agent-hook-listener/listener-state'
import type { AgentHookEventPayload } from '#shared/agent-hook-listener/listener-event'
import type { AgentHookSource } from '#shared/agent-hook-listener/transport/agent-hook-relay'
import { claudeHasRequestAwaitingUser } from '#shared/agent-hook-listener/claude-tool-request-identity'
import { retainClaudeSettledRequests } from '#shared/agent-hook-listener/claude-settled-permission-requests'
import { reduceHostTurnEnd } from '#shared/agent-hook-listener/state/agent-hook-turn-end-timing'
import { previousCodexTurnContext } from '#shared/agent-hook-listener/providers/codex/codex-session-start'
import {
  reportsOnlyClaudeModel,
  withReportedClaudeModel
} from '#shared/agent-hook-listener/providers/claude/lifecycle/claude-model-switch'
import {
  reportsOnlyComposerDraft,
  withReportedComposerDraft
} from '#shared/agent-hook-listener/providers/pi-family/reported-composer-draft'
import { buildRelayHookEnvelope } from '../publication/agent-hook-envelope-build'
import type { RelayHookForward } from '../server/agent-hook-server-contract'
import { MAX_CACHED_PANES, type CachedPaneEnvelopeMeta } from './agent-hook-cached-pane-status'
import {
  reconcileRelayClaudeCancel,
  withRelayClaudeTurnRevision
} from './agent-hook-interrupt-reconciliation'

type RelayHookAdmissionHost = {
  state: HookListenerState
  metadata: Map<string, CachedPaneEnvelopeMeta>
  isCanonicalPane: (paneKey: string) => boolean
  isPaneSurfaceRetired: (paneKey: string) => boolean
  clearPaneState: (paneKey: string) => void
  clearAssistantMessageRetry: (paneKey: string) => void
  forward: RelayHookForward
  checkAgentPresence: (paneKey: string) => Promise<void>
  cancelPresence?: (paneKey: string) => void
}

export type RelayHookAdmissionOptions = {
  isReplay?: boolean
  spooledAt?: number
  checkPresence?: boolean
  onAccepted?: (event: AgentHookEventPayload) => void
}

/** The relay's acquisition: a late answer restates the pane's cached row, which forwards like any
 *  change, so the desktop heals too. */
export function relayHookRootAcquisition(
  read: HookRootEvidenceReader | undefined,
  state: HookListenerState,
  apply: (event: AgentHookEventPayload) => unknown,
  answerBy?: number
): HookRootAcquisition | undefined {
  return (
    read && {
      read,
      answerBy,
      reconcile: (completion) => {
        const event = restateHookRoot(state, completion, 'AgentProcessExit')
        if (event) {
          apply(event)
        }
      }
    }
  )
}

/** Another agent process already owns the pane, and nothing proves that the sender is its root. */
function yieldsToPaneOwner(
  previous: AgentHookEventPayload | undefined,
  incoming: AgentHookEventPayload,
  evidence: ReturnType<typeof readHookProcessEvidence>
): boolean {
  return (
    previous !== undefined &&
    !previous.providerSessionOnly &&
    sameAgentStatusTerminalOwner(previous, incoming) &&
    // A proved root replaces a fallback owner instead of yielding to it.
    evidence?.verdict !== 'root' &&
    hasOtherAgentProcessOwner(previous.agentPresence, {
      agent: incoming.payload.agentType ?? 'unknown',
      process: incoming.agentPresence?.process
    })
  )
}

/** The event as this host reports it: without the listener's own flags, with what only this host knows. */
function withHostFacts(
  state: HookListenerState,
  previous: AgentHookEventPayload | undefined,
  revised: AgentHookEventPayload,
  isReplay: boolean
): AgentHookEventPayload {
  // Why: the relay is this pane's execution host, the only side that sees the event name.
  const {
    stopHookActive: _stopHookActive,
    nativeTurnKey: _nativeTurnKey,
    turnEndedAt: _turnEndedAt,
    turnEndDisposition: _turnEndDisposition,
    hostTurn: _hostTurn,
    ...unflagged
  } = revised
  return {
    ...unflagged,
    ...reduceHostTurnEnd(
      previousCodexTurnContext(previous, revised),
      revised,
      Date.now(),
      !isReplay
    ),
    // Only the relay sees every open request, so it states when none waits; the host pairs that with its wait.
    ...(statusHarnessOf(revised.payload) === 'claude' &&
    revised.payload.state === 'working' &&
    !claudeHasRequestAwaitingUser(state, revised.paneKey)
      ? { payload: { ...revised.payload, permissionSettled: true as const } }
      : {})
  }
}

/** Whether the desktop may treat the event as its retained owner's session going on. */
function forwardsContinuation(
  incoming: AgentHookEventPayload,
  event: AgentHookEventPayload
): boolean {
  const sender = incoming.agentPresence?.process
  const owner = event.agentPresence
  return (
    incoming.continuesOwnerSession === true &&
    (!owner?.process ||
      (event.payload.hasEarlierTurns !== true &&
        !owner.ended &&
        owner.agent === event.payload.agentType &&
        Boolean(sender && isSameAgentProcess(sender, owner.process))))
  )
}

/** A live hook proves its own process alive; only another process's hook casts doubt on the owner. */
function castsDoubtOnOwner(incoming: AgentHookEventPayload, event: AgentHookEventPayload): boolean {
  const sender = incoming.agentPresence?.process
  const owner = event.agentPresence
  return Boolean(
    sender && owner?.process && !owner.ended && !isSameAgentProcess(sender, owner.process)
  )
}

export function applyRelayHookEvent(
  host: RelayHookAdmissionHost,
  incoming: AgentHookEventPayload,
  source: AgentHookSource,
  env?: string,
  version?: string,
  options: RelayHookAdmissionOptions = {}
): AgentHookEventPayload | undefined {
  if (host.isCanonicalPane(incoming.paneKey)) {
    return undefined
  }
  const previous = host.state.lastStatusByPaneKey.get(incoming.paneKey)
  const evidence = readHookProcessEvidence(host.state, previous, {
    paneKey: incoming.paneKey,
    process: incoming.agentPresence?.process
  })
  if (yieldsToPaneOwner(previous, incoming, evidence)) {
    return undefined
  }
  const reportsOnlyModel = reportsOnlyClaudeModel(incoming)
  if (incoming.restatesClientRow || reportsOnlyModel) {
    // Why: if cached, its placeholder turn would replay as real state.
    if (!host.isPaneSurfaceRetired(incoming.paneKey)) {
      if (previous && reportsOnlyModel) {
        cacheRelayLegacyAgentStatus(
          host.state,
          withReportedClaudeModel(previous, incoming),
          MAX_CACHED_PANES,
          (paneKey) => host.clearPaneState(paneKey)
        )
      }
      host.forward(buildRelayHookEnvelope(incoming, source, env, version, options))
    }
    return undefined
  }
  const cancellation = reconcileRelayClaudeCancel(host.state, previous, incoming, source)
  if (cancellation.hold) {
    return previous
  }
  const preview = previewHookPresence(
    cancellation.event,
    previous,
    true,
    false,
    evidence?.verdict,
    evidence?.binding
  )
  const transitioned = preview.transitioned && {
    ...preview.transitioned,
    statusAdmissionSession: incoming.statusAdmissionSession
  }
  if (!transitioned) {
    return undefined
  }
  const revised = withRelayClaudeTurnRevision(
    previous,
    preview.exited ? { ...transitioned, providerSessionOnly: true } : transitioned,
    source
  )
  const event = withHostFacts(host.state, previous, revised, options.isReplay === true)
  // Drop retired-pane posts and cached status so clients cannot auto-resume a ghost pane onto an orphan’s live transcript (#12447).
  if (host.isPaneSurfaceRetired(event.paneKey)) {
    host.clearPaneState(event.paneKey)
    return undefined
  }
  if (event.payload.state !== 'done' || event.payload.lastAssistantMessage) {
    host.clearAssistantMessageRetry(event.paneKey)
  }
  // Why: replay sends the cached row, so typing must not restamp or rename the turn it reports.
  const cachedRow =
    previous && reportsOnlyComposerDraft(event) ? withReportedComposerDraft(previous, event) : event
  // Retain PostCompact replay identity so reconnect can recheck ownership instead of resurrecting a retired pane.
  if (
    !cacheRelayLegacyAgentStatus(host.state, cachedRow, MAX_CACHED_PANES, (paneKey) =>
      host.clearPaneState(paneKey)
    )
  ) {
    return undefined
  }
  host.cancelPresence?.(event.paneKey)
  const claudeSettledRequests = retainClaudeSettledRequests(
    host.metadata.get(event.paneKey)?.claudeSettledRequests,
    previous,
    event
  )
  host.metadata.delete(event.paneKey)
  host.metadata.set(event.paneKey, {
    source,
    env,
    version,
    ...(claudeSettledRequests ? { claudeSettledRequests } : {})
  })
  options.onAccepted?.(event)
  // Forward continuation metadata so desktop validates against its own retained owner even after a relay restart.
  host.forward(
    buildRelayHookEnvelope(event, source, env, version, {
      ...options,
      ...(forwardsContinuation(incoming, event)
        ? {
            continuesOwnerSession: true,
            ...(incoming.continuesFromSession
              ? { continuesFromSession: incoming.continuesFromSession }
              : {})
          }
        : {})
    })
  )
  if (options.checkPresence !== false && castsDoubtOnOwner(incoming, event)) {
    void host.checkAgentPresence(event.paneKey)
  }
  // Why: retries compare against the cached row by identity, so they must hold that exact row.
  return host.state.lastStatusByPaneKey.get(event.paneKey)
}
