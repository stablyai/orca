import { directRouteNetwork } from './direct-route-address'
import { RouteError, type DirectRoute, type RoutePreferences } from './route-preferences'

/** Leave single endpoints and slow retries on the transport's normal deadline. */
export function routeDialWindow(
  endpoint: string,
  count: number,
  firstRound: boolean
): number | undefined {
  return firstRound && count > 1
    ? directRouteNetwork(endpoint) === 'lan'
      ? 1500
      : 3000
    : undefined
}

export type VerifiedRoute<T> = {
  value: T
  /** A native session can be promoted in place. Desktop probes own just a status reply. */
  activate?: (signal: AbortSignal) => Promise<void>
  close?: () => void
}

export type DirectRouteProbe<T> = (
  endpoint: string,
  timeoutMs: number | undefined,
  signal: AbortSignal
) => Promise<VerifiedRoute<T>>

export function ensureRouteCurrent(signal: AbortSignal): void {
  if (signal.aborted) {
    throw new RouteError('cancelled')
  }
}

export type RouteAttempt<T> = { id: string; endpoint: string; verified: VerifiedRoute<T> }

export async function firstVerifiedRoute<T>(options: {
  paired: string
  candidates: readonly DirectRoute[]
  quick: boolean
  probe: DirectRouteProbe<T>
  signal: AbortSignal
  trying: (id: string | null) => void
  result: (endpoint: string, elapsedMs: number, error?: RouteError) => void
}): Promise<RouteAttempt<T>> {
  const { paired, candidates, quick, probe, signal, trying, result } = options
  let lastError = new RouteError('unreachable')
  try {
    for (const { id, url } of candidates) {
      ensureRouteCurrent(signal)
      const endpoint = url ?? paired
      const start = performance.now()
      trying(id)
      try {
        const verified = await probe(
          endpoint,
          routeDialWindow(endpoint, candidates.length, quick),
          signal
        )
        if (signal.aborted) {
          verified.close?.()
          throw new RouteError('cancelled')
        }
        result(endpoint, Math.round(performance.now() - start))
        return { id, endpoint, verified }
      } catch (err) {
        ensureRouteCurrent(signal)
        lastError = err instanceof RouteError ? err : new RouteError('unreachable')
        if (lastError.problem === 'cancelled') {
          throw lastError
        }
        result(endpoint, Math.round(performance.now() - start), lastError)
        if (lastError.problem === 'authorization') {
          throw lastError
        }
      }
    }
    throw lastError
  } finally {
    trying(null)
  }
}

export function automaticReturnCandidates(
  prefs: RoutePreferences,
  activeId: string | null
): DirectRoute[] {
  if (prefs.pinnedId || !activeId) {
    return []
  }
  const index = prefs.routes.findIndex((r) => r.id === activeId)
  return index > 0 ? prefs.routes.slice(0, index) : []
}

/** Own the single in-flight selection and release probes that were never promoted. */
export class RouteSelection<T> {
  private current?: AbortController

  constructor(
    private readonly probe: DirectRouteProbe<T>,
    private readonly trying: (id: string | null) => void,
    private readonly onResult: (endpoint: string, elapsedMs: number, error?: RouteError) => void
  ) {}

  get running(): boolean {
    return !!this.current
  }

  cancel(): void {
    this.current?.abort()
  }

  async run<R>(
    paired: string,
    candidates: DirectRoute[],
    quick: boolean,
    accept: (attempt: RouteAttempt<T>, signal: AbortSignal) => Promise<R>
  ): Promise<R> {
    this.cancel()
    const controller = new AbortController()
    this.current = controller
    const { signal } = controller
    try {
      const selected = await firstVerifiedRoute<T>({
        candidates,
        quick,
        probe: this.probe,
        signal,
        paired,
        trying: (id) => {
          if (!signal.aborted) {
            this.trying(id)
          }
        },
        result: this.onResult
      })
      try {
        ensureRouteCurrent(signal)
        return await accept(selected, signal)
      } finally {
        selected.verified.close?.()
      }
    } finally {
      if (this.current === controller) {
        this.current = undefined
      }
    }
  }
}
