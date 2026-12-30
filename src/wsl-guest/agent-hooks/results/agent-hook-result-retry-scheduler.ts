import { ClaudeHelperKillPoller } from '../../../shared/agent-hook-listener/providers/claude/transcripts/claude-helper-kill-poller'
import {
  pollCodexTranscriptStatus,
  readCodexTranscriptPoll,
  type CodexTranscriptPollReads
} from '../../../shared/agent-hook-listener/providers/codex/codex-transcript-poll'
// Retry late transcript results against the same cached event; one owner cancels both timer families before cache teardown.
import {
  hasPendingAgentResultText,
  preparePendingGrokResultDiscovery
} from '../../../shared/agent-hook-listener/grok-result-discovery'
import { normalizeHookPayload } from '../../../shared/agent-hook-listener/normalization/normalize-hook-payload'
import type { AgentHookEventPayload } from '../../../shared/agent-hook-listener/listener-event'
import type { HookListenerState } from '../../../shared/agent-hook-listener/listener-state'
import type { AgentHookSource } from '../../../shared/agent-hook-listener/transport/agent-hook-relay'
import { pickHostTurnEnd } from '../../../shared/agent-status/contracts/agent-status-types'
import {
  museHookPollPane,
  museLogOffset,
  nextMusePollDelay,
  shouldPollHookTranscript,
  hookTranscriptWatchPath,
  transcriptPollUpdate
} from '../../../shared/agent-hook-listener/transcript-poll-policy'
import { AgentTranscriptPollScheduler } from '../../../shared/agent-hook-listener/transcripts/agent-transcript-poll-scheduler'
import { errorMessage } from '../../../shared/errors/error-message'
import { RelayStatusExpiryTimers } from './agent-hook-expiry-timers'
import { AgentHookStopTranscriptReads } from './agent-hook-stop-transcript-reads'

const ASSISTANT_MESSAGE_RETRY_ATTEMPTS = 5
const ASSISTANT_MESSAGE_RETRY_MS = 50
const CODEX_SUBAGENT_POLL_MS = 1_000

type TranscriptPoll = {
  source: AgentHookSource
  body: unknown
  original: AgentHookEventPayload
  env?: string
  version?: string
  delayMs?: number
}

export type AgentHookResultRetryHost = {
  state: HookListenerState
  env: string
  /** Why: must be read live — a retry armed before stop() must not resurrect on a downed server. */
  isListening: () => boolean
  applyEvent: (
    event: AgentHookEventPayload,
    source: AgentHookSource,
    env?: string,
    version?: string
  ) => AgentHookEventPayload | undefined
}

export class AgentHookResultRetryScheduler {
  private assistantMessageRetryTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private transcriptPollScheduler: AgentTranscriptPollScheduler<TranscriptPoll>
  private host: AgentHookResultRetryHost
  private readonly claudeHelperKills: ClaudeHelperKillPoller
  readonly expiryTimers: RelayStatusExpiryTimers
  readonly stopTranscriptReads: AgentHookStopTranscriptReads

  constructor(host: AgentHookResultRetryHost) {
    this.host = host
    this.stopTranscriptReads = new AgentHookStopTranscriptReads(
      host,
      this.assistantMessageRetryTimers
    )
    this.claudeHelperKills = new ClaudeHelperKillPoller(host.state, {
      current: (paneKey) => host.state.lastStatusByPaneKey.get(paneKey),
      publish: (event) => {
        const stored = host.applyEvent(event, 'claude')
        if (stored) {
          // An ended task can owe a notification whose hook never arrives.
          this.expiryTimers.arm('claude', stored.paneKey)
        }
      },
      listening: host.isListening
    })
    this.expiryTimers = new RelayStatusExpiryTimers(host)
    this.transcriptPollScheduler = new AgentTranscriptPollScheduler(
      CODEX_SUBAGENT_POLL_MS,
      (paneKey, poll) => this.runTranscriptPoll(paneKey, poll)
    )
  }

  clearAll(): void {
    for (const timer of this.assistantMessageRetryTimers.values()) {
      clearTimeout(timer)
    }
    this.assistantMessageRetryTimers.clear()
    this.stopTranscriptReads.clearAll()
    this.transcriptPollScheduler.clearAll()
    this.claudeHelperKills.clearAll()
    this.expiryTimers.clearAll()
  }

  clearPane(paneKey: string): void {
    this.clearAssistantMessageRetry(paneKey)
    this.clearTranscriptPoll(paneKey)
    this.expiryTimers.clear(paneKey)
  }

  clearAssistantMessageRetry(paneKey: string): void {
    clearTimeout(this.assistantMessageRetryTimers.get(paneKey))
    this.assistantMessageRetryTimers.delete(paneKey)
  }

  clearTranscriptPoll(paneKey: string): void {
    this.transcriptPollScheduler.clear(paneKey)
    this.claudeHelperKills.clear(paneKey)
  }

  observeClaudeHook(row: AgentHookEventPayload, receivedAt?: number): void {
    this.claudeHelperKills.schedule(row, receivedAt)
  }

  activateClaudeHelperObservations(): void {
    this.claudeHelperKills.activate()
  }

  scheduleTranscriptPoll(
    source: AgentHookSource,
    body: unknown,
    original: AgentHookEventPayload,
    env?: string,
    version?: string,
    delayMs?: number
  ): void {
    if (source === 'claude') {
      return
    }
    // Why: a nested CLI of another kind inherits ORCA_PANE_KEY, so clearing here would silently end a live poll.
    if (source !== 'codex' && source !== 'muse') {
      return
    }
    if (!shouldPollHookTranscript(this.host.state, source, original)) {
      this.transcriptPollScheduler.clear(original.paneKey)
      return
    }
    // Codex keeps the scheduler's cadence; a Muse poll without a delay is a fresh hook's 1s poll.
    const museDelayMs = source === 'muse' ? (delayMs ?? nextMusePollDelay()) : undefined
    this.transcriptPollScheduler.schedule(
      original.paneKey,
      {
        source,
        body,
        original,
        env,
        version,
        delayMs: museDelayMs
      },
      hookTranscriptWatchPath(this.host.state, source, original.paneKey),
      museDelayMs
    )
  }

  rearmIgnoredMuseHook(body: unknown): void {
    const paneKey = museHookPollPane(this.host.state, body, this.host.env)
    if (!paneKey) {
      return
    }
    const poll = this.transcriptPollScheduler.peek(paneKey)
    if (
      poll?.source === 'muse' &&
      this.host.state.lastStatusByPaneKey.get(paneKey) === poll.original
    ) {
      this.scheduleTranscriptPoll('muse', poll.body, poll.original, poll.env, poll.version)
    }
  }

  private runTranscriptPoll(paneKey: string, poll: TranscriptPoll): void | Promise<void> {
    if (!this.ownsTranscriptPoll(paneKey, poll)) {
      return
    }
    if (poll.source !== 'codex') {
      this.applyTranscriptPoll(paneKey, poll, undefined)
      return
    }
    // Why: rollout reads stay off the event loop; the next tick waits for this one.
    return readCodexTranscriptPoll(this.host.state, paneKey).then((reads) => {
      // A hook that replaced the row mid-read owns the pane's poll now; its reads still apply.
      const current = this.transcriptPollScheduler.peek(paneKey)
      const owner = this.ownsTranscriptPoll(paneKey, poll)
        ? poll
        : current?.source === 'codex' && this.ownsTranscriptPoll(paneKey, current)
          ? current
          : undefined
      try {
        if (owner) {
          this.applyTranscriptPoll(paneKey, owner, reads)
        }
      } finally {
        reads.batch.release()
      }
    })
  }

  // Keep the identity check at callback time: a newer event supersedes this
  // payload even when its pane still has transcript children.
  private ownsTranscriptPoll(paneKey: string, { original }: TranscriptPoll): boolean {
    return (
      paneKey === original.paneKey &&
      this.host.isListening() &&
      this.host.state.lastStatusByPaneKey.get(original.paneKey) === original
    )
  }

  private applyTranscriptPoll(
    paneKey: string,
    poll: TranscriptPoll,
    codexReads: CodexTranscriptPollReads | undefined
  ): void {
    const { source, body, original, env, version } = poll
    const logOffset = source === 'muse' ? museLogOffset(this.host.state, paneKey) : undefined
    const agentTypeOverride =
      original.payload.agentType !== source ? original.payload.agentType : undefined
    const event = codexReads
      ? pollCodexTranscriptStatus(this.host.state, original, body, this.host.env, codexReads)
      : normalizeHookPayload(
          this.host.state,
          source,
          body,
          this.host.env,
          agentTypeOverride ? { agentTypeOverride } : undefined
        )
    if (!event) {
      return
    }
    const update = transcriptPollUpdate(source, original, event)
    // Why: the next tick's identity check compares against the stored row, not the update it was copied from.
    const next = update ? this.host.applyEvent(update, source, env, version) : original
    if (next) {
      const quiet = !update && museLogOffset(this.host.state, paneKey) === logOffset
      const delayMs = source === 'muse' ? nextMusePollDelay(poll.delayMs, quiet) : undefined
      this.scheduleTranscriptPoll(source, body, next, env, version, delayMs)
    }
  }

  scheduleAssistantMessageRetry(
    source: AgentHookSource,
    body: unknown,
    original: AgentHookEventPayload,
    env?: string,
    version?: string,
    attempt = 1,
    discoveryReady = false
  ): void {
    if (
      original.payload.lastAssistantMessage ||
      !hasPendingAgentResultText(source, body, original.payload.state) ||
      attempt > ASSISTANT_MESSAGE_RETRY_ATTEMPTS
    ) {
      return
    }
    this.clearAssistantMessageRetry(original.paneKey)
    if (!discoveryReady) {
      const discovery = preparePendingGrokResultDiscovery(source, body)
      if (discovery) {
        // Why: slug-group discovery can outlive the bounded flush timers, so its completion drives the first retry.
        void discovery
          .then(() => {
            if (this.host.isListening()) {
              this.applyAssistantMessageRetry(source, body, original, env, version, 1, true)
            }
          })
          .catch((err) => {
            process.stderr.write(
              `[relay-hook-server] Grok result discovery failed: ${errorMessage(err)}\n`
            )
          })
        return
      }
    }
    const timer = setTimeout(() => {
      try {
        this.assistantMessageRetryTimers.delete(original.paneKey)
        this.applyAssistantMessageRetry(
          source,
          body,
          original,
          env,
          version,
          attempt + 1,
          discoveryReady
        )
      } catch (err) {
        process.stderr.write(
          `[relay-hook-server] assistant message retry failed: ${errorMessage(err)}\n`
        )
      }
    }, ASSISTANT_MESSAGE_RETRY_MS)
    this.assistantMessageRetryTimers.set(original.paneKey, timer)
    if (typeof timer.unref === 'function') {
      timer.unref()
    }
  }

  private applyAssistantMessageRetry(
    source: AgentHookSource,
    body: unknown,
    original: AgentHookEventPayload,
    env: string | undefined,
    version: string | undefined,
    nextAttempt: number,
    requireExactOriginal: boolean
  ): void {
    const current = this.host.state.lastStatusByPaneKey.get(original.paneKey)
    if (
      !current ||
      (requireExactOriginal && current !== original) ||
      current.payload.agentType !== original.payload.agentType ||
      current.payload.prompt !== original.payload.prompt ||
      current.payload.lastAssistantMessage
    ) {
      return
    }
    const agentTypeOverride =
      original.payload.agentType !== source ? original.payload.agentType : undefined
    const event = normalizeHookPayload(
      this.host.state,
      source,
      body,
      this.host.env,
      agentTypeOverride ? { agentTypeOverride } : undefined
    )
    if (!event?.payload.lastAssistantMessage) {
      this.scheduleAssistantMessageRetry(
        source,
        body,
        original,
        env,
        version,
        nextAttempt,
        requireExactOriginal
      )
      return
    }
    // Why: the retry only adds text to the same turn end, so it restates that end instead of minting one.
    this.host.applyEvent({ ...event, ...pickHostTurnEnd(current) }, source, env, version)
  }
}
