export type ListenerSet<Args extends unknown[] = []> = {
  /** Same function for the set's whole life, so `useSyncExternalStore` can take it as is. */
  subscribe: (listener: (...args: Args) => void) => () => void
  /** Calls listeners in subscription order; one that throws stops the rest. */
  notify: (...args: Args) => void
}

export function createListenerSet<Args extends unknown[] = []>(): ListenerSet<Args> {
  const listeners = new Set<(...args: Args) => void>()
  return {
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    notify: (...args) => {
      for (const listener of listeners) {
        listener(...args)
      }
    }
  }
}
