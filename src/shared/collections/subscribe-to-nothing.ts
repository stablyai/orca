const unsubscribe = (): void => {}

/** For `useSyncExternalStore` while there is nothing to follow; a constant, so React never resubscribes. */
export const subscribeToNothing = (): (() => void) => unsubscribe
