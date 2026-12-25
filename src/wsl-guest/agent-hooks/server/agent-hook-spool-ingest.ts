import {
  relayHookRootAcquisition,
  type RelayHookAdmissionOptions
} from '../status/agent-hook-event-admission'
import { admitRelayOpenCodeTui } from './agent-hook-request'
import { checkHookOwnerPresence } from '../../../shared/agent-hook-listener/presence/agent-hook-owner-presence'
import type { HookRootEvidenceReader } from '../../../shared/agent-hook-listener/presence/hook-process-root-evidence'
import { normalizeHookPayload } from '../../../shared/agent-hook-listener/normalization/normalize-hook-payload'
import type { HookListenerState } from '../../../shared/agent-hook-listener/listener-state'
import type { AgentHookEventPayload } from '../../../shared/agent-hook-listener/listener-event'
import {
  isAgentHookSource,
  type AgentHookRelayEnvelope,
  type AgentHookSource,
  type AgentHookUnavailableEnvelope
} from '../../../shared/agent-hook-listener/transport/agent-hook-relay'
import {
  buildCachedPaneReplayEnvelope,
  selectReplayableCachedPanes,
  type CachedPaneEnvelopeMeta
} from '../status/agent-hook-cached-pane-status'
import type { RelayHookForward } from './agent-hook-server-contract'
import {
  buildSpoolHookBody,
  drainAgentHookSpoolAsync,
  type SpoolRecord
} from '../../../shared/agent-hook-listener/transport/agent-hook-spool'
import { hookBodyEnv, hookBodyVersion } from '../publication/agent-hook-envelope-build'
import { hookRootAnswerDeadline } from '../../../shared/agent-hook-listener/presence/hook-root-attempts'
import type { RelayProviderHookNormalization } from '../status/agent-hook-provider-normalization'
import { prefetchAntigravityHookTranscriptReadsWithin } from '../../../shared/agent-hook-listener/providers/antigravity/antigravity-hook-transcript-prefetch'
import {
  withPrefetchedAntigravityTranscriptReads,
  type PrefetchedAntigravityTranscriptReads
} from '../../../shared/agent-hook-listener/providers/antigravity/antigravity-transcript-prefetch-scope'
import { errorMessage } from '../../../shared/errors/error-message'

const MAX_SPOOL_BACKLOG = 1024
const CLAUDE_TOOL_HOOK_EVENTS = new Set([
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'PostToolBatch'
])
const BACKLOG_SUPERSEDING_EVENTS = new Set([
  'UserPromptSubmit',
  'Stop',
  'StopFailure',
  'SessionEnd',
  'PostToolBatch'
])

/** Holds drained Claude envelopes until the app attaches, then flushes them with guest-clock age. */
export class RelaySpoolBacklog {
  private entries: { envelope: AgentHookRelayEnvelope; spooledAt: number }[] = []
  private consumeDrained: (() => void) | null = null

  reset(): void {
    this.entries = []
    this.consumeDrained = null
  }

  setConsumer(consume: () => void): void {
    this.consumeDrained = consume
  }

  enqueue(
    envelope: AgentHookRelayEnvelope | AgentHookUnavailableEnvelope,
    spooledAt: number
  ): void {
    if ('statusUnavailable' in envelope || envelope.source !== 'claude') {
      return
    }
    if (
      envelope.toolAgentId !== undefined &&
      envelope.hookEventName !== undefined &&
      CLAUDE_TOOL_HOOK_EVENTS.has(envelope.hookEventName)
    ) {
      return
    }
    this.entries.push({ envelope, spooledAt })
    if (this.entries.length > MAX_SPOOL_BACKLOG) {
      this.entries.shift()
    }
  }

  clearPane(paneKey: string): void {
    if (this.entries.length > 0) {
      this.entries = this.entries.filter((entry) => entry.envelope.paneKey !== paneKey)
    }
  }

  forwardFor(
    forward: RelayHookForward,
    paneKey: string,
    spooledAt: number | undefined
  ): RelayHookForward {
    if (spooledAt !== undefined) {
      return (envelope) => this.enqueue(envelope, spooledAt)
    }
    if (this.entries.length === 0) {
      return forward
    }
    return (envelope) => {
      // Only turn-ending or turn/batch-replacing live hooks supersede older queued entries; keep parallel tool starts.
      if (
        !('statusUnavailable' in envelope) &&
        envelope.hookEventName !== undefined &&
        BACKLOG_SUPERSEDING_EVENTS.has(envelope.hookEventName)
      ) {
        this.clearPane(paneKey)
      }
      forward(envelope)
    }
  }

  private flush(
    forward: RelayHookForward,
    isPaneSurfaceRetired: (paneKey: string) => boolean
  ): number {
    const queued = this.entries.splice(0)
    const now = Date.now()
    let replayed = 0
    for (const { envelope, spooledAt } of queued) {
      if (isPaneSurfaceRetired(envelope.paneKey)) {
        continue
      }
      forward({
        ...envelope,
        isReplay: true,
        spooledAgeMs: Math.max(0, Math.round(now - spooledAt))
      })
      replayed += 1
    }
    const consume = this.consumeDrained
    this.consumeDrained = null
    consume?.()
    return replayed
  }

  drain(
    endpointDir: string,
    state: HookListenerState,
    env: string,
    hostOf: (record: SpoolRecord) => RelayHookSpoolHost
  ): Promise<void> {
    return drainRelayHookSpool(endpointDir, state, env, hostOf, this)
  }

  replayAll(options: {
    livePolytokenOnly?: boolean
    state: HookListenerState
    metaByPaneKey: Map<string, CachedPaneEnvelopeMeta>
    isPaneSurfaceRetired: (paneKey: string) => boolean
    dropPane: (paneKey: string) => void
    checkAgentPresence: (paneKey: string) => Promise<void>
    forward: RelayHookForward
  }): number {
    const replayed = this.flush(options.forward, options.isPaneSurfaceRetired)
    const replayable = selectReplayableCachedPanes({
      cachedByPaneKey: new Map(options.state.lastStatusByPaneKey),
      metaByPaneKey: options.metaByPaneKey,
      isPaneSurfaceRetired: options.isPaneSurfaceRetired,
      dropPane: options.dropPane
    })
    let count = replayed
    for (const { event, meta } of replayable) {
      if (options.livePolytokenOnly && meta.source === 'polytoken') {
        continue
      }
      count++
      void options.checkAgentPresence(event.paneKey)
      options.forward(buildCachedPaneReplayEnvelope({ event, meta }))
    }
    return count
  }
}

type RelayHookSpoolHost = {
  livePolytokenOnly?: boolean
  isCurrent?: () => boolean
  providerNormalization?: RelayProviderHookNormalization
  checkAgentPresence?: (paneKey: string) => Promise<void>
  readHookRootEvidence?: HookRootEvidenceReader
  /** The drain's one answer deadline, shared by all its records. */
  answerBy?: number
  apply: (
    event: AgentHookEventPayload,
    source: AgentHookSource,
    env?: string,
    version?: string,
    admission?: RelayHookAdmissionOptions
  ) => void
  onAccepted?: (event: AgentHookEventPayload) => void
  onIgnoredDshHook?: (body: unknown, env?: string, version?: string) => void
  isPaneSurfaceRetired: (paneKey: string) => boolean
  getAgentLaunchToken: (paneKey: string) => string | undefined
}

export function ingestRelayHookSpoolRecord(
  record: SpoolRecord,
  state: HookListenerState,
  env: string,
  host: RelayHookSpoolHost
): Promise<void> | void {
  if (
    !isAgentHookSource(record.source) ||
    (host.livePolytokenOnly && record.source === 'polytoken')
  ) {
    return
  }
  const body = buildSpoolHookBody(record)
  const source = record.source
  const apply = (antigravityReads?: PrefetchedAntigravityTranscriptReads) => {
    if (host.isCurrent && !host.isCurrent()) {
      throw new Error('Relay hook spool replay interrupted')
    }
    if (!isAgentHookSource(record.source)) {
      return
    }
    const options: Parameters<typeof normalizeHookPayload>[4] = {
      admitOpenCodeTui: (identity) => admitRelayOpenCodeTui(host, identity),
      deferCompactOwnershipToClient: true,
      isReplay: true
    }
    const event = withPrefetchedAntigravityTranscriptReads(antigravityReads, () =>
      host.providerNormalization
        ? host.providerNormalization.normalize(state, source, body, env, options)
        : normalizeHookPayload(state, source, body, env, options)
    )
    if (event) {
      host.apply(event, source, hookBodyEnv(body), hookBodyVersion(body), {
        isReplay: true,
        spooledAt: record.receivedAt,
        onAccepted: host.onAccepted
      })
    } else if (source === 'dsh') {
      host.onIgnoredDshHook?.(body, hookBodyEnv(body), hookBodyVersion(body))
    }
  }
  const pending = host.checkAgentPresence
    ? checkHookOwnerPresence(
        state,
        record.source,
        body,
        env,
        host.checkAgentPresence,
        relayHookRootAcquisition(
          host.readHookRootEvidence,
          state,
          (event) =>
            host.apply(event, source, hookBodyEnv(body), hookBodyVersion(body), {
              checkPresence: false
            }),
          host.answerBy
        )
      )
    : undefined
  if (record.source === 'antigravity') {
    return Promise.resolve(pending)
      .then(() =>
        prefetchAntigravityHookTranscriptReadsWithin(state, body, { includeStopReply: true })
      )
      .then(apply)
  }
  return pending ? pending.then(() => apply()) : apply()
}

/** Replay the relay's spool in order; `hostOf` binds each record's host. */
export async function drainRelayHookSpool(
  endpointDir: string,
  state: HookListenerState,
  env: string,
  hostOf: (record: SpoolRecord) => RelayHookSpoolHost,
  backlog?: RelaySpoolBacklog
): Promise<void> {
  backlog?.reset()
  // Why: records replay in order before the listener binds; one answer allowance covers them all.
  const answerBy = hookRootAnswerDeadline()
  try {
    await drainAgentHookSpoolAsync({
      endpointDir,
      getPersistedLaunchTokenHash: () => undefined,
      deferConsume: backlog ? (consume) => backlog.setConsumer(consume) : undefined,
      ingest: (record) =>
        ingestRelayHookSpoolRecord(record, state, env, { ...hostOf(record), answerBy })
    })
  } catch (err) {
    // Keep the listener starting on downstream failure; the intact spool can retry next restart.
    process.stderr.write(`[relay-hook-server] spool replay failed: ${errorMessage(err)}\n`)
  }
}
