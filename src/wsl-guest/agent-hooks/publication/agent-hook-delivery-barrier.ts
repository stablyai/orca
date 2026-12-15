import type { RelayDispatcher } from '../../transport/publication/dispatcher'

type Barrier = { inFlight: Map<number, number>; waiters: Set<() => void> }
const barriers = new WeakMap<RelayDispatcher, Barrier>()

function barrierOf(dispatcher: RelayDispatcher): Barrier {
  let barrier = barriers.get(dispatcher)
  if (!barrier) {
    barrier = { inFlight: new Map(), waiters: new Set() }
    barriers.set(dispatcher, barrier)
  }
  return barrier
}

export function trackAgentHookWrite(
  dispatcher: RelayDispatcher,
  clientId: number,
  notify: () => void,
  publish: (onSettled: () => void) => boolean
): boolean {
  let accepted = false
  let settledSync = false
  const ok = publish(() => {
    if (!accepted) {
      settledSync = true
      return
    }
    const inFlight = barriers.get(dispatcher)?.inFlight
    if (!inFlight) {
      return
    }
    const next = (inFlight.get(clientId) ?? 1) - 1
    if (next <= 0) {
      inFlight.delete(clientId)
      notify()
    } else {
      inFlight.set(clientId, next)
    }
  })
  if (ok) {
    accepted = true
    if (!settledSync) {
      const inFlight = barrierOf(dispatcher).inFlight
      inFlight.set(clientId, (inFlight.get(clientId) ?? 0) + 1)
    }
  }
  return ok
}

export function notifyAgentHookDeliveryWaiters(dispatcher: RelayDispatcher): void {
  const waiters = barriers.get(dispatcher)?.waiters
  if (!waiters?.size) {
    return
  }
  for (const wake of Array.from(waiters)) {
    wake()
  }
}

export function waitForAgentHookDelivery(
  dispatcher: RelayDispatcher,
  clientId: number,
  hasPending: () => boolean,
  signal?: AbortSignal
): Promise<void> {
  const isIdle = (): boolean =>
    (barriers.get(dispatcher)?.inFlight.get(clientId) ?? 0) === 0 && !hasPending()
  if (signal?.aborted || isIdle()) {
    return Promise.resolve()
  }
  const waiters = barrierOf(dispatcher).waiters
  return new Promise<void>((resolve) => {
    const finish = (): void => {
      signal?.removeEventListener('abort', finish)
      waiters.delete(check)
      resolve()
    }
    const check = (): void => {
      if (isIdle()) {
        finish()
      }
    }
    waiters.add(check)
    signal?.addEventListener('abort', finish, { once: true })
  })
}
