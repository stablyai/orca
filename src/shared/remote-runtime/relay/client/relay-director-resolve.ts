import * as z from 'zod'
import { parseRetryAfterHeaderMs } from '../../../network/retry-after-header'
import type { MobileRelayEndpoint } from '../mobile-relay-credential-contract'
import { lazyZodSchema } from '../../../schema/lazy-zod-schema'

const MAX_RESPONSE_BYTES = 16 * 1024
// Cap director pacing so one header cannot park recovery indefinitely.
export const RELAY_DIRECTOR_RETRY_AFTER_MAX_MS = 120_000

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

export class RelayDirectorResolveTimeoutError extends Error {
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
}): Promise<MobileRelayEndpoint> {
  const fetchImpl = args.fetchImpl ?? fetch
  let answered = false
  const directorFetch = async (url: string, init: RequestInit): Promise<Response> => {
    const response = await fetchImpl(url, init)
    answered = true
    return response
  }
  try {
    return await postResolve({ ...args, fetchImpl: directorFetch }, args.relay.directorUrl)
  } catch (error) {
    const fallback = frontDoorFallbackOrigin(args.relay)
    // Only when the director never answered (network failure or timeout), never after a status.
    if (answered || !fallback) {
      throw error
    }
    // Where the director's hostname is unreachable (mainland China), the cell origin the host was
    // last handed is often its front door, which answers resolve for hosts on the edge. The cell
    // already receives this resume token on every dial. Only an answer naming that origin itself
    // is used; a pause it asks for (429/503 Retry-After) is honoured; any other refusal keeps the
    // director's error, so it can never read as a refused credential.
    let resolved: MobileRelayEndpoint
    try {
      resolved = await postResolve({ ...args, fetchImpl }, fallback)
    } catch (fallbackError) {
      if (
        fallbackError instanceof RelayDirectorHttpError &&
        (fallbackError.status === 429 || fallbackError.status === 503) &&
        fallbackError.retryAfterMs !== null
      ) {
        throw fallbackError
      }
      throw error
    }
    if (resolved.cellUrl !== fallback) {
      throw error
    }
    return resolved
  }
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

function isCanonicalHttpsOrigin(value: string): boolean {
  try {
    const parsed = new URL(value)
    return parsed.protocol === 'https:' && parsed.origin === value
  } catch {
    return false
  }
}
