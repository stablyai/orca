import { WSL_POLYTOKEN_ADMISSION_PATH } from '#shared/agent-hook-listener/transport/wsl-hook-relay-contract'
import { isPlainRecord } from '#shared/validation/plain-record'
import type { RelayHookServerOptions } from './agent-hook-server-contract'
import { checkHookOwnerPresence } from '../../../shared/agent-hook-listener/presence/agent-hook-owner-presence'
import type { HookRootEvidenceReader } from '../../../shared/agent-hook-listener/presence/hook-process-root-evidence'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { HOOK_REQUEST_SLOWLORIS_MS } from '../../../shared/agent-hook-listener/listener-limits'
import { mergeAgentHookRequestHeaders } from '../../../shared/agent-hook-listener/hook-envelope'
import {
  isHookRequestPayloadTooLargeError,
  readRequestBody
} from '../../../shared/agent-hook-listener/request-body'
import { resolveHookSource } from '../../../shared/agent-hook-listener/source-routing'
import { isMatchingAgentHookToken } from '../../../shared/agent-hook-listener/transport/agent-hook-token-check'
import type { createHookTransportInterferenceTracker } from '../../../shared/agent-hook-listener/transport/agent-hook-transport-interference'
import { isHookRequestTruncatedError } from '../../../shared/agent-hook-listener/transport/agent-hook-transport-interference'
import type { HookListenerState } from '../../../shared/agent-hook-listener/listener-state'
import type { AgentHookEventPayload } from '../../../shared/agent-hook-listener/listener-event'
import type { AgentHookSource } from '../../../shared/agent-hook-listener/transport/agent-hook-relay'
import type { AgentHookResultRetryScheduler } from '../results/agent-hook-result-retry-scheduler'
import { hookBodyEnv, hookBodyVersion } from '../publication/agent-hook-envelope-build'
import { bindOpenCodeTuiSession } from '../../../shared/agent-hook-listener/opencode-session-registry'
import type { RelayProviderHookNormalization } from '../status/agent-hook-provider-normalization'
import {
  relayHookRootAcquisition,
  type RelayHookAdmissionOptions
} from '../status/agent-hook-event-admission'
import { CLAUDE_AGENT_VIEW_PATH } from '../../../shared/agent-hook-listener/providers/claude/view/claude-agent-view'
import { withPrefetchedAntigravityTranscriptReads } from '../../../shared/agent-hook-listener/providers/antigravity/antigravity-transcript-prefetch-scope'
import { withStopTranscriptReadsSkipped } from '../../../shared/agent-hook-listener/transcript-lines'
import { errorMessage } from '../../../shared/errors/error-message'

export async function handleRelayHookRequest(
  req: IncomingMessage,
  res: ServerResponse,
  options: {
    isCurrent: () => boolean
    token: string
    allowPolytokenProfile?: RelayHookServerOptions['allowPolytokenProfile']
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
): Promise<void> {
  if (req.method !== 'POST') {
    res.writeHead(404)
    res.end()
    return
  }
  if (!isMatchingAgentHookToken(req.headers['x-orca-agent-hook-token'], options.token)) {
    res.writeHead(403)
    res.end()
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
    if (pathname === WSL_POLYTOKEN_ADMISSION_PATH) {
      const profile = req.headers['x-orca-polytoken-profile']
      const allowed =
        typeof profile === 'string' &&
        /^[a-f0-9]{64}$/.test(profile) &&
        (await options.allowPolytokenProfile?.(profile).catch(() => false))
      res.writeHead(allowed && options.isCurrent() ? 204 : 403)
      res.end()
      return
    }
    if (pathname === CLAUDE_AGENT_VIEW_PATH) {
      const body = await readRequestBody(req)
      const reply = options.isCurrent() ? await options.forwardClaudeAgentView?.(body) : {}
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(reply ?? {}))
      return
    }
    const source = resolveHookSource(pathname)
    if (!source) {
      res.writeHead(404)
      res.end()
      return
    }
    const body = await readRequestBody(req)
    if (!options.isCurrent()) {
      res.writeHead(204)
      res.end()
      return
    }
    const hookBody = mergeAgentHookRequestHeaders(body, req.headers)
    if (source === 'polytoken' && options.allowPolytokenProfile) {
      const profile = req.headers['x-orca-polytoken-profile']
      const allowed =
        typeof profile === 'string' &&
        /^[a-f0-9]{64}$/.test(profile) &&
        isPlainRecord(hookBody) &&
        typeof hookBody.paneKey === 'string' &&
        typeof hookBody.launchToken === 'string' &&
        (await options
          .allowPolytokenProfile(profile, {
            paneKey: hookBody.paneKey,
            launchToken: hookBody.launchToken
          })
          .catch(() => false))
      if (!allowed || !options.isCurrent()) {
        res.writeHead(403)
        res.end()
        return
      }
    }
    if (await options.ingestTmuxHook?.(source, hookBody)) {
      res.writeHead(204)
      res.end()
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
      )
    )
    const antigravityPrefetch =
      source === 'antigravity'
        ? await options.providerNormalization.antigravityTranscriptPrefetcher.prefetch(
            options.state,
            hookBody,
            { includeStopReply: true }
          )
        : undefined
    let admittedOpenCodeTuiOwner = false
    let event: AgentHookEventPayload | null = null
    try {
      if (!options.isCurrent()) {
        res.writeHead(204)
        res.end()
        return
      }
      const normalize = () =>
        options.providerNormalization.normalize(options.state, source, hookBody, options.env, {
          deferCompactOwnershipToClient: true,
          deferRowRestatementToClient: true,
          admitOpenCodeTui: (identity) => {
            const admission = admitRelayOpenCodeTui(options, identity)
            admittedOpenCodeTuiOwner = admission === true
            return admission
          }
        })
      event =
        source === 'antigravity'
          ? withPrefetchedAntigravityTranscriptReads(antigravityPrefetch?.reads, () =>
              withStopTranscriptReadsSkipped(normalize)
            ).value
          : normalize()
    } finally {
      antigravityPrefetch?.release()
    }
    if (source === 'muse' && !event) {
      options.retryScheduler.rearmIgnoredMuseHook(hookBody)
    } else if (source === 'dsh' && !event) {
      options.retryScheduler.expiryTimers.rearmIgnoredDshHook(
        hookBody,
        hookBodyEnv(hookBody),
        hookBodyVersion(hookBody)
      )
    }
    if (event) {
      // TODO: once normalizeHookPayload returns validated env/version, drop bodyEnv/bodyVersion and source them from the listener result.
      const env = hookBodyEnv(hookBody)
      const version = hookBodyVersion(hookBody)
      const stored = options.applyEvent(event, source, env, version, {
        onAccepted: (row) => options.retryScheduler.observeClaudeHook(row)
      })
      if (stored) {
        if (admittedOpenCodeTuiOwner) {
          bindOpenCodeTuiSession(options.state, source, hookBody, event.providerSession?.id)
        }
        // Antigravity Stop reply retries run asynchronously via stopTranscriptReads, never sync normalizeHookPayload.
        if (source !== 'antigravity') {
          options.retryScheduler.scheduleAssistantMessageRetry(
            source,
            hookBody,
            stored,
            env,
            version
          )
        }
        options.retryScheduler.stopTranscriptReads.schedule(source, hookBody, stored, env, version)
        options.retryScheduler.scheduleTranscriptPoll(source, hookBody, stored, env, version)
        options.retryScheduler.expiryTimers.arm(source, stored.paneKey, env, version)
      }
    }
    res.writeHead(204)
    res.end()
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
    res.writeHead(204)
    res.end()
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
