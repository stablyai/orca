/** Main → window signal that runtime records changed; the window re-lists them. */
export const EPHEMERAL_VM_RUNTIMES_CHANGED_CHANNEL = 'ephemeralVm:runtimesChanged'

type EphemeralVmRuntimesChangedListener = () => void
const runtimesChangedListeners = new Set<EphemeralVmRuntimesChangedListener>()
let runtimesVersion = 0

/** Monotonic counter bumped on every store write so readers can cache without polling the file. */
export function ephemeralVmRuntimesVersion(): number {
  return runtimesVersion
}

/** Lets UI owners mirror lifecycle status (suspend, resume, cleanup) without polling the file. */
export function onEphemeralVmRuntimesChanged(
  listener: EphemeralVmRuntimesChangedListener
): () => void {
  runtimesChangedListeners.add(listener)
  return () => runtimesChangedListeners.delete(listener)
}

export function notifyEphemeralVmRuntimesChanged(): void {
  runtimesVersion += 1
  for (const listener of runtimesChangedListeners) {
    try {
      listener()
    } catch {
      // A UI mirror must never fail a durable lifecycle write.
    }
  }
}
