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

/** Keeps the scope across a queue hand-off; outside one, `run` is returned as it is. */
export function bindExactEnvironmentLookups<A extends unknown[], R>(
  run: (...args: A) => R
): (...args: A) => R {
  return exactEnvironmentLookups() ? AsyncResource.bind(run) : run
}
