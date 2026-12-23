import { AsyncLocalStorage, AsyncResource } from 'node:async_hooks'

const exactLookups = new AsyncLocalStorage<true>()

/** Runs `work` with every saved-server lookup it makes, nested and later ones included, matching
 *  ids only: a relayed call must never reach a server merely named like a removed one's id. */
export function withExactEnvironmentLookups<T>(work: () => Promise<T>): Promise<T> {
  return exactLookups.run(true, work)
}

export function exactEnvironmentLookups(): boolean {
  return exactLookups.getStore() === true
}

/** Runs a queued call in its own caller's scope: a queue starts it from the call before it, which
 *  may be a relayed one, so a call made outside the scope must leave it. */
export function bindExactEnvironmentLookups<A extends unknown[], R>(
  run: (...args: A) => R
): (...args: A) => R {
  return exactEnvironmentLookups()
    ? AsyncResource.bind(run)
    : (...args: A) => exactLookups.exit(() => run(...args))
}
