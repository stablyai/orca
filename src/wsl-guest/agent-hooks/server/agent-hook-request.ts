import { checkHookOwnerPresence } from '#shared/agent-hook-listener/presence/agent-hook-owner-presence'
import type { HookRootEvidenceReader } from '#shared/agent-hook-listener/presence/hook-process-root-evidence'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { HOOK_REQUEST_SLOWLORIS_MS } from '#shared/agent-hook-listener/listener-limits'
import { translateCustomStatusHookBody } from '#shared/agent-hook-listener/custom-status-hook'
import { mergeAgentHookRequestHeaders } from '#shared/agent-hook-listener/hook-envelope'
import {
  isHookRequestPayloadTooLargeError,
  readRequestBody
} from '#shared/agent-hook-listener/request-body'
import {
  resolveCustomHookRoute,
  resolveHookSource
} from '#shared/agent-hook-listener/source-routing'
import { isMatchingAgentHookToken } from '#shared/agent-hook-listener/transport/agent-hook-token-check'
import type { createHookTransportInterferenceTracker } from '#shared/agent-hook-listener/transport/agent-hook-transport-interference'
import { isHookRequestTruncatedError } from '#shared/agent-hook-listener/transport/agent-hook-transport-interference'
import type { HookListenerState } from '#shared/agent-hook-listener/listener-state'
import type { AgentHookEventPayload } from '#shared/agent-hook-listener/listener-event'
import type { AgentHookSource } from '#shared/agent-hook-listener/transport/agent-hook-relay'
import type { AgentHookResultRetryScheduler } from '../results/agent-hook-result-retry-scheduler'
import { hookBodyEnv, hookBodyVersion } from '../publication/agent-hook-envelope-build'
import { bindOpenCodeTuiSession } from '#shared/agent-hook-listener/opencode-session-registry'
import type { RelayProviderHookNormalization } from '../status/agent-hook-provider-normalization'
import {
  relayHookRootAcquisition,
  type RelayHookAdmissionOptions
} from '../status/agent-hook-event-admission'
import { CLAUDE_AGENT_VIEW_PATH } from '#shared/agent-hook-listener/providers/claude/view/claude-agent-view'
import { withPrefetchedAntigravityTranscriptReads } from '#shared/agent-hook-listener/providers/antigravity/antigravity-transcript-prefetch-scope'
import { withStopTranscriptReadsSkipped } from '#shared/agent-hook-listener/transcript-lines'
import { errorMessage } from '#shared/errors/error-message'

type RelayHookRequestOptions = {
  isCurrent: () => boolean
  token: string
  forwardClaudeAgentView?: (body: unknown) => Promise<unknown>
  env: string
  state: HookListenerState
  checkAgentPresence: (paneKey: string) => Promise<void>
  readHookRootEvidence?: HookRootEvidenceReader
  providerNormalization: RelayProviderHookNormalization
  isPaneSurfaceRetired: (paneKey: string) => boolean
  getAgentLaunchToken: (paneKey: string) => string | undefined
  applyEvent: (
    event: AgentHookEventPayload,
    source: AgentHookSource,
    env?: string,
    version?: string,
    admission?: RelayHookAdmissionOptions
  ) => AgentHookEventPayload | undefined
  ingestTmuxHook?: (source: AgentHookSource, body: unknown) => Promise<boolean>
  retryScheduler: AgentHookResultRetryScheduler
  transportInterference: ReturnType<typeof createHookTransportInterferenceTracker>
}

type HookRoute = {
  source: AgentHookSource
  custom: ReturnType<typeof resolveCustomHookRoute>
}

function respondEmpty(res: ServerResponse, status: number): void {
  res.writeHead(status)
  res.end()
}

/** The posted body in the shape the source's own hooks have. */
function readHookBody(
  body: unknown,
  headers: IncomingMessage['headers'],
  custom: HookRoute['custom'],
  state: HookListenerState
): ReturnType<typeof mergeAgentHookRequestHeaders> {
  const merged = mergeAgentHookRequestHeaders(body, headers)
  return custom?.translateStatusPayload
    ? translateCustomStatusHookBody(merged, {
        isTurnActive: (paneKey) => {
          const turn = state.lastStatusByPaneKey.get(paneKey)?.payload.state
          return turn === 'working' || turn === 'waiting'
        }
      })
    : merged
}

function normalizeHook(
  options: RelayHookRequestOptions,
  { source, custom }: HookRoute,
  hookBody: unknown,
  antigravityReads: Parameters<typeof withPrefetchedAntigravityTranscriptReads>[0]
): { event: AgentHookEventPayload | null; admittedOpenCodeTuiOwner: boolean } {
  let admittedOpenCodeTuiOwner = false
  const normalize = () =>
    options.providerNormalization.normalize(options.state, source, hookBody, options.env, {
      deferCompactOwnershipToClient: true,
      deferRowRestatementToClient: true,
      ...(custom
        ? {
            agentTypeOverride: custom.agentId,
            ...(custom.harness ? { harness: custom.harness } : {})
          }
        : {}),
      admitOpenCodeTui: (identity) => {
        const admission = admitRelayOpenCodeTui(options, identity)
        admittedOpenCodeTuiOwner = admission === true
        return admission
      }
    })
  const event =
    source === 'antigravity'
      ? withPrefetchedAntigravityTranscriptReads(antigravityReads, () =>
          withStopTranscriptReadsSkipped(normalize)
        ).value
      : normalize()
  return { event, admittedOpenCodeTuiOwner }
}

/** Muse and DSH wait for a result that an ignored hook can announce. */
function rearmAfterIgnoredHook(
  retryScheduler: AgentHookResultRetryScheduler,
  source: AgentHookSource,
  hookBody: unknown
): void {
  if (source === 'muse') {
    retryScheduler.rearmIgnoredMuseHook(hookBody)
  } else if (source === 'dsh') {
    retryScheduler.expiryTimers.rearmIgnoredDshHook(
      hookBody,
      hookBodyEnv(hookBody),
      hookBodyVersion(hookBody)
    )
  }
}

/** Stores and forwards the event, then starts the reads that find what the hook left out. */
function applyHookAndFollowUp(
  options: RelayHookRequestOptions,
  source: AgentHookSource,
  hookBody: unknown,
  event: AgentHookEventPayload,
  admittedOpenCodeTuiOwner: boolean
): void {
  // TODO: once normalizeHookPayload returns validated env/version, drop bodyEnv/bodyVersion and source them from the listener result.
  const env = hookBodyEnv(hookBody)
  const version = hookBodyVersion(hookBody)
  const stored = options.applyEvent(event, source, env, version, {
    onAccepted: (row) => options.retryScheduler.observeClaudeHook(row)
  })
  if (!stored) {
    return
  }
  if (admittedOpenCodeTuiOwner) {
    bindOpenCodeTuiSession(options.state, source, hookBody, event.providerSession?.id)
  }
  // Antigravity Stop reply retries run asynchronously via stopTranscriptReads, never sync normalizeHookPayload.
  if (source !== 'antigravity') {
    options.retryScheduler.scheduleAssistantMessageRetry(source, hookBody, stored, env, version)
  }
  options.retryScheduler.stopTranscriptReads.schedule(source, hookBody, stored, env, version)
  options.retryScheduler.scheduleTranscriptPoll(source, hookBody, stored, env, version)
  options.retryScheduler.expiryTimers.arm(source, stored.paneKey, env, version)
}

export async function handleRelayHookRequest(
  req: IncomingMessage,
  res: ServerResponse,
  options: RelayHookRequestOptions
): Promise<void> {
  if (req.method !== 'POST') {
    respondEmpty(res, 404)
    return
  }
  if (!isMatchingAgentHookToken(req.headers['x-orca-agent-hook-token'], options.token)) {
    respondEmpty(res, 403)
    return
  }
  // Why: track our own destroy so the slowloris cap can't be misread as outside interference.
  let destroyedBySlowlorisCap = false
  req.setTimeout(HOOK_REQUEST_SLOWLORIS_MS, () => {
    destroyedBySlowlorisCap = true
    req.destroy()
  })
  try {
    const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname
    if (pathname === CLAUDE_AGENT_VIEW_PATH) {
      const body = await readRequestBody(req)
      const reply = options.isCurrent() ? await options.forwardClaudeAgentView?.(body) : {}
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(reply ?? {}))
      return
    }
    const custom = resolveCustomHookRoute(pathname)
    const source = resolveHookSource(pathname) ?? custom?.source ?? null
    if (!source) {
      respondEmpty(res, 404)
      return
    }
    const body = await readRequestBody(req)
    if (!options.isCurrent()) {
      respondEmpty(res, 204)
      return
    }
    const hookBody = readHookBody(body, req.headers, custom, options.state)
    if (await options.ingestTmuxHook?.(source, hookBody)) {
      respondEmpty(res, 204)
      return
    }
    await checkHookOwnerPresence(
      options.state,
      source,
      hookBody,
      options.env,
      options.checkAgentPresence,
      relayHookRootAcquisition(options.readHookRootEvidence, options.state, (event) =>
        options.applyEvent(event, source, hookBodyEnv(hookBody), hookBodyVersion(hookBody), {
          checkPresence: false
        })
      ),
      custom?.agentId
    )
    const antigravityPrefetch =
      source === 'antigravity'
        ? await options.providerNormalization.antigravityTranscriptPrefetcher.prefetch(
            options.state,
            hookBody,
            { includeStopReply: true }
          )
        : undefined
    let normalized: ReturnType<typeof normalizeHook>
    try {
      if (!options.isCurrent()) {
        respondEmpty(res, 204)
        return
      }
      normalized = normalizeHook(options, { source, custom }, hookBody, antigravityPrefetch?.reads)
    } finally {
      antigravityPrefetch?.release()
    }
    const { event, admittedOpenCodeTuiOwner } = normalized
    if (event) {
      applyHookAndFollowUp(options, source, hookBody, event, admittedOpenCodeTuiOwner)
    } else {
      rearmAfterIgnoredHook(options.retryScheduler, source, hookBody)
    }
    respondEmpty(res, 204)
  } catch (err) {
    if (isHookRequestPayloadTooLargeError(err)) {
      // Reset, not 413: POSIX hook scripts spool an event for replay only when curl fails (#15791).
      process.stderr.write(`[relay-hook-server] refused ${req.url}: ${err.message}\n`)
      req.destroy()
      return
    }
    // Count remote truncations too so a blocked relay names the cause rather than an anonymous request failure (#11217).
    if (isHookRequestTruncatedError(err) && !destroyedBySlowlorisCap) {
      options.transportInterference.record({ source: null, error: err })
    }
    // Fail open with 204 so hook errors cannot block agents, but log failures for diagnosis.
    process.stderr.write(`[relay-hook-server] hook request failed: ${errorMessage(err)}\n`)
    respondEmpty(res, 204)
  }
}

export function admitRelayOpenCodeTui(
  host: {
    isPaneSurfaceRetired: (paneKey: string) => boolean
    getAgentLaunchToken: (paneKey: string) => string | undefined
  },
  identity: Pick<AgentHookEventPayload, 'paneKey' | 'launchToken'>
): boolean | 'preserve-poster' {
  if (host.isPaneSurfaceRetired(identity.paneKey)) {
    return false
  }
  const expected = host.getAgentLaunchToken(identity.paneKey)
  return expected ? identity.launchToken?.trim() === expected : 'preserve-poster'
}
