import {
  ClaudeSessionContinuationTracker,
  resolvePaneClaudeContinuation
} from '#shared/agent-hook-listener/providers/claude/session-continuation/claude-session-continuation'
import type { AgentHookEventPayload } from '#shared/agent-hook-listener/listener-event'
import type { HookListenerState } from '#shared/agent-hook-listener/listener-state'
import { probeAgentProcessPresence } from '#shared/agent-status/process/agent-process-presence-probe'

export class RelayAgentPresence {
  private readonly pending = new WeakMap<AgentHookEventPayload, Promise<void>>()
  private readonly claudeContinuations = new ClaudeSessionContinuationTracker()

  constructor(
    private readonly state: Pick<HookListenerState, 'lastStatusByPaneKey'>,
    /** Restates the pane's current row, which may be newer than the one a check started on. */
    private readonly publish: (event: AgentHookEventPayload) => void
  ) {}

  cancel(paneKey?: string): void {
    if (paneKey === undefined) {
      this.claudeContinuations.requests.clear()
    } else {
      this.claudeContinuations.requests.cancel(paneKey)
    }
  }

  check(paneKey: string): Promise<void> {
    const row = this.current(paneKey)
    if (!row) {
      return Promise.resolve()
    }
    const existing = this.pending.get(row)
    if (existing) {
      return existing
    }
    const check = this.followClaudeSessionContinuation(row)
      .then(() => this.probe(this.current(paneKey)))
      .finally(() => this.pending.delete(row))
    this.pending.set(row, check)
    return check
  }

  private current(paneKey: string): AgentHookEventPayload | undefined {
    return this.state.lastStatusByPaneKey.get(paneKey)
  }

  private probe(owner: AgentHookEventPayload | undefined): Promise<void> {
    if (!owner?.agentPresence?.process || owner.agentPresence.ended) {
      return Promise.resolve()
    }
    const presence = owner.agentPresence
    let suspended: boolean | undefined
    const check = probeAgentProcessPresence(presence.process, undefined, undefined, (observed) => {
      suspended = observed
    }).then((verdict) => {
      if (verdict === 'exited' && this.current(owner.paneKey) === owner) {
        this.publish({
          ...owner,
          isReplay: undefined,
          hookEventName: 'AgentProcessExit',
          agentPresence: { ...presence, ended: true }
        })
      } else if (
        this.current(owner.paneKey) === owner &&
        (suspended === true) !== (presence.suspended === true)
      ) {
        const { suspended: _suspended, ...unsuspended } = presence
        this.publish({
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
  private async followClaudeSessionContinuation(row: AgentHookEventPayload): Promise<void> {
    const next = await resolvePaneClaudeContinuation(
      this.claudeContinuations,
      this.state.lastStatusByPaneKey,
      row.paneKey,
      () => this.current(row.paneKey) === row
    )
    if (next && this.current(row.paneKey) === row) {
      this.publish({
        ...row,
        providerSession: next,
        isReplay: true,
        hookEventName: undefined,
        hasExplicitPrompt: undefined
      })
    }
  }
}
