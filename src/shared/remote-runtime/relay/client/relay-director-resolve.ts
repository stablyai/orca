import * as z from 'zod'
import { parseRetryAfterHeaderMs } from '../../../network/retry-after-header'
import { isCanonicalHttpsOrigin } from '../canonical-https-origin'
import type { MobileRelayEndpoint } from '../mobile-relay-credential-contract'
import { lazyZodSchema } from '../../../schema/lazy-zod-schema'

const MAX_RESPONSE_BYTES = 16 * 1024
// Cap director pacing so one header cannot park recovery indefinitely.
export const RELAY_DIRECTOR_RETRY_AFTER_MAX_MS = 120_000
// A director that never answered stays unreachable briefly. Try the last cell front door first so
// each recovery attempt does not pay another resolve timeout; any refusal there still asks the
// director, so a moved host is never pinned to a stale cell for long.
const DIRECTOR_FAILURE_TTL_MS = 60_000
const MAX_REMEMBERED_DIRECTOR_FAILURES = 16
type RecentDirectorFailure = { at: number; reason: 'timeout' | 'network' }
const directorFailures = new Map<string, RecentDirectorFailure>()

function directorFailureKey(relay: MobileRelayEndpoint): string {
  return `${relay.directorUrl}\n${relay.relayHostId}`
}

function isRecentDirectorFailure(key: string, now: number): boolean {
  const failure = directorFailures.get(key)
  if (!failure) {
    return false
  }
  const age = now - failure.at
  if (age >= 0 && age < DIRECTOR_FAILURE_TTL_MS) {
    return true
  }
  directorFailures.delete(key)
  return false
}

function rememberDirectorFailure(key: string, now: number, error: unknown): void {
  directorFailures.delete(key)
  directorFailures.set(key, {
    at: now,
    reason: error instanceof RelayDirectorResolveTimeoutError ? 'timeout' : 'network'
  })
  if (directorFailures.size > MAX_REMEMBERED_DIRECTOR_FAILURES) {
    const oldest = directorFailures.keys().next().value
    if (oldest !== undefined) {
      directorFailures.delete(oldest)
    }
  }
}

export function clearRelayDirectorFailuresForTests(): void {
  directorFailures.clear()
}

// Honor bounded director Retry-After pacing instead of redialing overloaded service on local backoff.
export class RelayDirectorHttpError extends Error {
  readonly name = 'RelayDirectorHttpError'

  constructor(
    readonly status: number,
    readonly retryAfterMs: number | null
  ) {
    super(`relay director resolve failed (${status})`)
  }
}

class RelayDirectorResolveTimeoutError extends Error {
  readonly name = 'RelayDirectorResolveTimeoutError'

  constructor(readonly timeoutMs: number) {
    super(`relay director resolve timed out after ${timeoutMs}ms`)
  }
}

// On lossy networks a TCP connect alone can take 4s+, so a 5s budget can expire before TLS.
// Healthy resolves keep the short budget; after one times out, the next gets 10s until one succeeds.
export class RelayResolveTimeoutBudget {
  private widened = false

  get timeoutMs(): number {
    return this.widened ? 10_000 : 5_000
  }

  succeeded(): void {
    this.widened = false
  }

  // Other failures (HTTP status, bad body) say nothing about the budget.
  failed(error: unknown): void {
    this.widened ||= error instanceof RelayDirectorResolveTimeoutError
  }
}

// 0 when the director asked for nothing, so it only ever floors a local backoff.
export function relayDirectorRetryAfterMs(error: Error | null): number {
  return error instanceof RelayDirectorHttpError ? (error.retryAfterMs ?? 0) : 0
}

const ResolveResponseSchema = lazyZodSchema(() =>
  z
    .object({
      v: z.literal(1),
      cellUrl: z.string().refine(isCanonicalHttpsOrigin),
      assignmentEpoch: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
      leaseExpiresAt: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
    })
    .strict()
)

export async function resolveRelayEndpoint(args: {
  relay: MobileRelayEndpoint
  resumeToken: string
  fetchImpl?: (url: string, init: RequestInit) => Promise<Response>
  timeoutMs?: number
  now?: () => number
}): Promise<MobileRelayEndpoint> {
  const fetchImpl = args.fetchImpl ?? fetch
  const now = args.now ?? Date.now
  const failureKey = directorFailureKey(args.relay)
  const fallback = frontDoorFallbackOrigin(args.relay)
  let firstFrontDoor: FrontDoorResult | undefined
  if (fallback && isRecentDirectorFailure(failureKey, now())) {
    firstFrontDoor = await resolveAtFrontDoor({ ...args, fetchImpl }, fallback)
    if (firstFrontDoor.ok) {
      return firstFrontDoor.relay
    }
  }
  let answered = false
  const directorFetch = async (url: string, init: RequestInit): Promise<Response> => {
    const response = await fetchImpl(url, init)
    answered = true
    return response
  }
  try {
    const resolved = await postResolve(
      { ...args, fetchImpl: directorFetch },
      args.relay.directorUrl
    )
    directorFailures.delete(failureKey)
    return resolved
  } catch (error) {
    // Only when the director never answered (network failure or timeout), never after a status.
    if (answered) {
      directorFailures.delete(failureKey)
      throw error
    }
    if (!fallback) {
      throw error
    }
    rememberDirectorFailure(failureKey, now(), error)
    // Where the director's hostname is unreachable (mainland China), the cell origin the host was
    // last handed is often its front door, which answers resolve for hosts on the edge. The cell
    // already receives this resume token on every dial. Only an answer naming that origin itself
    // is used; a pause it asks for (429/503 Retry-After) is honoured; any other refusal keeps the
    // director's error, so it can never read as a refused credential.
    const frontDoor = firstFrontDoor ?? (await resolveAtFrontDoor({ ...args, fetchImpl }, fallback))
    if (!frontDoor.ok) {
      if (isRetryAfterPause(frontDoor.error)) {
        throw frontDoor.error
      }
      throw error
    }
    return frontDoor.relay
  }
}

type FrontDoorResult = { ok: true; relay: MobileRelayEndpoint } | { ok: false; error: Error }

async function resolveAtFrontDoor(
  args: {
    relay: MobileRelayEndpoint
    resumeToken: string
    fetchImpl: (url: string, init: RequestInit) => Promise<Response>
    timeoutMs?: number
  },
  fallback: string
): Promise<FrontDoorResult> {
  try {
    const resolved = await postResolve(args, fallback)
    return resolved.cellUrl === fallback
      ? { ok: true, relay: resolved }
      : { ok: false, error: new Error('relay front door named another cell') }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error : new Error(String(error)) }
  }
}

function isRetryAfterPause(error: Error): boolean {
  return (
    error instanceof RelayDirectorHttpError &&
    (error.status === 429 || error.status === 503) &&
    error.retryAfterMs !== null
  )
}

function frontDoorFallbackOrigin(relay: MobileRelayEndpoint): string | null {
  return isCanonicalHttpsOrigin(relay.cellUrl) && relay.cellUrl !== relay.directorUrl
    ? relay.cellUrl
    : null
}

async function postResolve(
  args: {
    relay: MobileRelayEndpoint
    resumeToken: string
    fetchImpl: (url: string, init: RequestInit) => Promise<Response>
    timeoutMs?: number
  },
  origin: string
): Promise<MobileRelayEndpoint> {
  const controller = new AbortController()
  const timeoutMs = args.timeoutMs ?? 5000
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const url = new URL('/v1/resolve', origin)
    const response = await args.fetchImpl(url.toString(), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        v: 1,
        relayHostId: args.relay.relayHostId,
        resumeToken: args.resumeToken
      }),
      signal: controller.signal
    })
    if (!response.ok) {
      throw new RelayDirectorHttpError(
        response.status,
        parseRetryAfterHeaderMs(
          response.headers.get('retry-after'),
          RELAY_DIRECTOR_RETRY_AFTER_MAX_MS
        )
      )
    }
    const declaredLength = Number(response.headers.get('content-length') ?? 0)
    if (declaredLength > MAX_RESPONSE_BYTES) {
      throw new Error('relay director resolve response too large')
    }
    const raw = await response.text()
    if (new TextEncoder().encode(raw).byteLength > MAX_RESPONSE_BYTES) {
      throw new Error('relay director resolve response too large')
    }
    const resolved = ResolveResponseSchema.parse(JSON.parse(raw) as unknown)
    return {
      ...args.relay,
      cellUrl: resolved.cellUrl,
      assignmentEpoch: resolved.assignmentEpoch
    }
  } catch (error) {
    throw controller.signal.aborted ? new RelayDirectorResolveTimeoutError(timeoutMs) : error
  } finally {
    clearTimeout(timer)
  }
}
