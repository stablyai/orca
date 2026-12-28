export type ListenerSet = {
  /** Same function for the set's whole life, so `useSyncExternalStore` can take it as is. */
  subscribe: (listener: () => void) => () => void
  /** Calls listeners in subscription order; one that throws stops the rest. */
  notify: () => void
}

export function createListenerSet(): ListenerSet {
  const listeners = new Set<() => void>()
  return {
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    notify: () => {
      for (const listener of listeners) {
        listener()
      }
    }
  }
}
