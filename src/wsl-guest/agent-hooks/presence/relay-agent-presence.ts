import {
  ClaudeSessionContinuationTracker,
  resolvePaneClaudeContinuation
} from '../../../shared/agent-hook-listener/claude-session-continuation'
import type { AgentHookEventPayload } from '../../../shared/agent-hook-listener/listener-event'
import type { HookListenerState } from '../../../shared/agent-hook-listener/listener-state'
import { probeAgentProcessPresence } from '../../../shared/agent-status/process/agent-process-presence-probe'

export class RelayAgentPresence {
  private readonly pending = new WeakMap<AgentHookEventPayload, Promise<void>>()
  private readonly claudeContinuations = new ClaudeSessionContinuationTracker()

  constructor(private readonly state: Pick<HookListenerState, 'lastStatusByPaneKey'>) {}

  cancel(paneKey?: string): void {
    if (paneKey === undefined) {
      this.claudeContinuations.requests.clear()
    } else {
      this.claudeContinuations.requests.cancel(paneKey)
    }
  }

  check(
    row: AgentHookEventPayload | undefined,
    current: () => AgentHookEventPayload | undefined,
    publish: (event: AgentHookEventPayload) => void
  ): Promise<void> {
    if (!row || current() !== row) {
      return Promise.resolve()
    }
    const existing = this.pending.get(row)
    if (existing) {
      return existing
    }
    const check = this.followClaudeSessionContinuation(row, current, publish)
      .then(() => this.probe(current(), current, publish))
      .finally(() => this.pending.delete(row))
    this.pending.set(row, check)
    return check
  }

  private probe(
    owner: AgentHookEventPayload | undefined,
    current: () => AgentHookEventPayload | undefined,
    publish: (event: AgentHookEventPayload) => void
  ): Promise<void> {
    if (!owner?.agentPresence?.process || owner.agentPresence.ended) {
      return Promise.resolve()
    }
    const presence = owner.agentPresence
    let suspended: boolean | undefined
    const check = probeAgentProcessPresence(presence.process, undefined, undefined, (observed) => {
      suspended = observed
    }).then((verdict) => {
      if (verdict === 'exited' && current() === owner) {
        publish({
          ...owner,
          isReplay: undefined,
          hookEventName: 'AgentProcessExit',
          agentPresence: { ...presence, ended: true }
        })
      } else if (current() === owner && (suspended === true) !== (presence.suspended === true)) {
        const { suspended: _suspended, ...unsuspended } = presence
        publish({
          ...owner,
          isReplay: undefined,
          hookEventName: undefined,
          hasExplicitPrompt: undefined,
          agentPresence: suspended ? { ...unsuspended, suspended: true } : unsuspended
        })
      }
    })

    return check
  }

  /** Same rebinding as the client's hook server (#24117); the relay owns this host's transcripts. */
  private async followClaudeSessionContinuation(
    row: AgentHookEventPayload,
    current: () => AgentHookEventPayload | undefined,
    publish: (event: AgentHookEventPayload) => void
  ): Promise<void> {
    const next = await resolvePaneClaudeContinuation(
      this.claudeContinuations,
      this.state.lastStatusByPaneKey,
      row.paneKey,
      () => current() === row
    )
    if (next && current() === row) {
      publish({
        ...row,
        providerSession: next,
        isReplay: true,
        hookEventName: undefined,
        hasExplicitPrompt: undefined
      })
    }
  }
}
