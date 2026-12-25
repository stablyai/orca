import type { AgentHookEventPayload } from '../../../shared/agent-hook-listener/listener-event'
import { normalizeAgentStatusPayload } from '../../../shared/agent-status/contracts/agent-status-types'
import {
  droidStopTranscriptPath,
  droidVerdictFields,
  droidVerdictRetryDelayMs,
  readDroidTurnVerdictAsync
} from '../../../shared/agent-hook-listener/providers/droid/droid-turn-outcome'
import { retainClaudeLeadModel } from '../../../shared/agent-hook-listener/providers/claude/lifecycle/claude-roster-state'
import {
  claudeReplyModelChange,
  claudeReplyModelRetryDelayMs,
  claudeStopReplyModelTranscriptPath,
  readClaudeTranscriptReplyModelAsync
} from '../../../shared/agent-hook-listener/providers/claude/transcripts/claude-transcript-reply-model'
import type { AgentHookSource } from '../../../shared/agent-hook-listener/transport/agent-hook-relay'
import {
  hasPendingAgentResultText,
  parseHookBodyPayloadRecord
} from '../../../shared/agent-hook-listener/grok-result-discovery'
import {
  areAllAntigravityReadSlotsAbandoned,
  isAntigravityTranscriptPathStalled,
  registerAntigravityPrefetchController,
  withAntigravityTranscriptReadSlot
} from '../../../shared/agent-hook-listener/providers/antigravity/antigravity-transcript-async-reads'
import { readLastAssistantFromTranscriptAsync } from '../../../shared/agent-hook-listener/transcript-reader'
import type { AgentHookResultRetryHost } from './agent-hook-result-retry-scheduler'

/** What a Stop's transcript adds to its row, read after the Stop lands. */
type StopTranscriptRead<T> = {
  transcriptPath: (
    source: AgentHookSource,
    original: AgentHookEventPayload,
    body: unknown
  ) => string | undefined
  /** Matches the live pane row this read may still restate; defaults to exact identity with `original`. */
  currentRow?: (
    current: AgentHookEventPayload | undefined,
    original: AgentHookEventPayload
  ) => AgentHookEventPayload | undefined
  /** undefined: not written yet, read again; null: nothing to add. */
  read: (
    transcriptPath: string,
    owns: () => boolean,
    paneKey: string
  ) => Promise<T | null | undefined>
  retryDelayMs: (attempt: number) => number | undefined
  /** The Stop's row with the find, dated at the Stop; undefined adds nothing. */
  restate: (
    original: AgentHookEventPayload,
    found: T,
    stoppedAt: number
  ) => AgentHookEventPayload | undefined
}

/** Droid appends its turn verdict just after Stop. */
const droidVerdictRead: StopTranscriptRead<'failure' | 'cancellation'> = {
  transcriptPath: droidStopTranscriptPath,
  read: (transcriptPath, owns) => readDroidTurnVerdictAsync(transcriptPath, owns),
  retryDelayMs: droidVerdictRetryDelayMs,
  restate: (original, verdict, stoppedAt) => ({
    ...original,
    payload: { ...original.payload, ...droidVerdictFields(verdict, stoppedAt) }
  })
}

/** Claude hooks name the model only at SessionStart; the Stop's reply names the one /model set. */
function claudeReplyModelRead(host: AgentHookResultRetryHost): StopTranscriptRead<string> {
  return {
    transcriptPath: claudeStopReplyModelTranscriptPath,
    // null (the reply isn't written yet) reads again like nothing found.
    read: async (transcriptPath, owns) =>
      (await readClaudeTranscriptReplyModelAsync(transcriptPath, owns)) ?? undefined,
    retryDelayMs: claudeReplyModelRetryDelayMs,
    restate: (original, reply) => {
      const model = claudeReplyModelChange(original.payload.model, reply)
      if (!model) {
        return undefined
      }
      retainClaudeLeadModel(host.state, original.paneKey, model)
      return { ...original, payload: { ...original.payload, model } }
    }
  }
}

const ANTIGRAVITY_REPLY_RETRY_ATTEMPTS = 5
const ANTIGRAVITY_REPLY_RETRY_MS = 50
const ANTIGRAVITY_REPLY_READ_MAX_MS = 20_000

/** Antigravity Stop reply text read off the relay event loop so transcript_full.jsonl never blocks it (#55044). */
function antigravityReplyRead(host: AgentHookResultRetryHost): StopTranscriptRead<string> {
  return {
    transcriptPath: (source, original, body) => {
      if (
        source !== 'antigravity' ||
        original.payload.lastAssistantMessage ||
        !hasPendingAgentResultText(source, body, original.payload.state)
      ) {
        return undefined
      }
      const record = parseHookBodyPayloadRecord(body)
      const transcriptPath = record?.transcriptPath ?? record?.transcript_path
      return typeof transcriptPath === 'string' && transcriptPath.trim().length > 0
        ? transcriptPath.trim()
        : undefined
    },
    // Allow restatements of this exact Stop (hookEventName cleared) while rejecting any later Stop or new turn.
    currentRow: (current, original) => {
      if (!current) {
        return undefined
      }
      if (current === original) {
        return current
      }
      return !current.providerSessionOnly &&
        current.hookEventName === undefined &&
        current.turnEndDisposition === original.turnEndDisposition &&
        current.payload.agentType === original.payload.agentType &&
        current.payload.state === original.payload.state &&
        current.payload.prompt === original.payload.prompt &&
        !current.payload.lastAssistantMessage &&
        current.providerSession?.id === original.providerSession?.id &&
        current.turnEndedAt === original.turnEndedAt &&
        current.hostTurn?.completed?.turnKey === original.hostTurn?.completed?.turnKey
        ? current
        : undefined
    },
    read: async (transcriptPath, owns, paneKey) => {
      if (
        isAntigravityTranscriptPathStalled(transcriptPath) ||
        areAllAntigravityReadSlotsAbandoned()
      ) {
        return null
      }
      const controller = new AbortController()
      const unregister = registerAntigravityPrefetchController(host.state, paneKey, controller)
      const timer = setTimeout(() => controller.abort(), ANTIGRAVITY_REPLY_READ_MAX_MS)
      timer.unref?.()
      const keepReading = () => owns() && !controller.signal.aborted
      try {
        // Keep fallback Stop reads within the same 2-slot cap so abandoned opens cannot spill extra libuv opens.
        return await withAntigravityTranscriptReadSlot(
          paneKey,
          keepReading,
          () => readLastAssistantFromTranscriptAsync(transcriptPath, keepReading),
          undefined,
          { path: transcriptPath, signal: controller.signal, state: host.state }
        )
      } finally {
        clearTimeout(timer)
        unregister()
      }
    },
    retryDelayMs: (attempt) =>
      attempt < ANTIGRAVITY_REPLY_RETRY_ATTEMPTS ? ANTIGRAVITY_REPLY_RETRY_MS : undefined,
    restate: (current, text) => {
      const payload = normalizeAgentStatusPayload({
        ...current.payload,
        lastAssistantMessage: text,
        lastAssistantMessageIsToolOutput: undefined
      })
      if (!payload) {
        return undefined
      }
      return {
        ...current,
        replyCandidate: text,
        hookEventName: undefined,
        hasExplicitPrompt: undefined,
        payload
      }
    }
  }
}

/** Reads one kind of Stop transcript find off the event loop onto that Stop's row. */
class StopTranscriptReader<T> {
  constructor(
    private readonly host: AgentHookResultRetryHost,
    private readonly spec: StopTranscriptRead<T>,
    /** Per-pane timers; a shared map lets the scheduler's clears end these reads too. */
    private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  ) {}

  clearAll(): void {
    for (const timer of this.timers.values()) {
      clearTimeout(timer)
    }
    this.timers.clear()
  }

  schedule(
    source: AgentHookSource,
    body: unknown,
    original: AgentHookEventPayload,
    env?: string,
    version?: string
  ): void {
    const transcriptPath = this.spec.transcriptPath(source, original, body)
    if (!transcriptPath) {
      return
    }
    const paneKey = original.paneKey
    // Dated at the Stop, as on the local path, not when the find lands.
    const stoppedAt = Date.now()
    const target = (): AgentHookEventPayload | undefined => {
      if (!this.host.isListening()) {
        return undefined
      }
      const current = this.host.state.lastStatusByPaneKey.get(paneKey)
      return this.spec.currentRow
        ? this.spec.currentRow(current, original)
        : current === original
          ? current
          : undefined
    }
    const owns = () => target() !== undefined
    const read = (attempt: number, delayMs: number): void => {
      clearTimeout(this.timers.get(paneKey))
      const timer = setTimeout(() => {
        this.timers.delete(paneKey)
        void this.spec.read(transcriptPath, owns, paneKey).then((found) => {
          const current = target()
          if (!current) {
            return
          }
          const retryMs = found === undefined ? this.spec.retryDelayMs(attempt) : undefined
          if (retryMs !== undefined) {
            read(attempt + 1, retryMs)
            return
          }
          const restated = found ? this.spec.restate(current, found, stoppedAt) : undefined
          if (restated) {
            // A restatement of the Stop never opens another turn.
            const { opensTurn: _opensTurn, ...sameTurn } = restated
            this.host.applyEvent(sameTurn, source, env, version)
          }
        })
      }, delayMs)
      timer.unref?.()
      this.timers.set(paneKey, timer)
    }
    read(1, 0)
  }
}

/** What a Stop's transcript adds after it lands: Droid's turn verdict, Claude's reply model. */
export class AgentHookStopTranscriptReads {
  private readonly readers: {
    schedule: StopTranscriptReader<unknown>['schedule']
    clearAll: () => void
  }[]

  /** Droid shares the scheduler's reply-retry timers; Claude keeps its own, since a Claude Stop
   *  without its text also arms the reply-text retry. */
  constructor(
    host: AgentHookResultRetryHost,
    sharedTimers: Map<string, ReturnType<typeof setTimeout>>
  ) {
    this.readers = [
      new StopTranscriptReader(host, droidVerdictRead, sharedTimers),
      new StopTranscriptReader(host, claudeReplyModelRead(host)),
      new StopTranscriptReader(host, antigravityReplyRead(host), sharedTimers)
    ]
  }

  schedule(...args: Parameters<StopTranscriptReader<unknown>['schedule']>): void {
    for (const reader of this.readers) {
      reader.schedule(...args)
    }
  }

  clearAll(): void {
    for (const reader of this.readers) {
      reader.clearAll()
    }
  }
}
