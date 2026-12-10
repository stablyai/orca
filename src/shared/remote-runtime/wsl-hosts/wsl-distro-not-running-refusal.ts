// A background read refused so it would not boot a stopped WSL distro (E9). The text is the contract:
// it reaches the renderer through IPC and remote clients as a plain `runtime_error` message.

/** `retryStartsIt`: false where the surface's Retry is itself background and can't start it. */
export function wslDistroStoppedMessage(distro: string, retryStartsIt = true): string {
  return retryStartsIt
    ? `WSL distro '${distro}' is not running. Retry, or open a terminal in it, to start it.`
    : `WSL distro '${distro}' is not running. Open a terminal in it to start it.`
}

export function wslDistroUnverifiableMessage(distro: string): string {
  return `WSL didn't answer whether '${distro}' is running, so Orca left it alone. Retry in a moment.`
}

/**
 * A local bridge project once the bridge is offline (slice 10). Matched as a stopped refusal, so
 * pollers keep their last data and never retry into the distro; no act lifts it.
 */
export function wslBridgeOfflineMessage(distro: string): string {
  return `Projects in WSL distro '${distro}' opened from Windows are offline. Move them to the ${distro} host, or remove them from Orca.`
}

const BRIDGE_OFFLINE_REFUSAL = /Projects in WSL distro '([^']+)' opened from Windows are offline\./

/** The distro an offline-bridge refusal names (as spelled), or null for any other error. */
export function wslBridgeOfflineRefusalDistro(message: string): string | null {
  return BRIDGE_OFFLINE_REFUSAL.exec(message)?.[1] ?? null
}

// Any wording after the sentence counts, so callers that phrase the remedy differently still match.
const NOT_RUNNING_REFUSAL =
  /WSL distro '([^']+)' is not running\.|WSL didn't answer whether '([^']+)' is running|Projects in WSL distro '([^']+)' opened from Windows are offline\./

/**
 * The gate's stopped or unverifiable refusal, matched by text: over IPC and RPC only the message
 * survives. A poller keeps its last data on it instead of reporting a failure.
 */
export function isWslDistroNotRunningRefusal(error: unknown): boolean {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  return NOT_RUNNING_REFUSAL.test(message)
}

/** The distro a stopped or unverifiable refusal names, lower-cased; null for any other error. */
export function wslNotRunningRefusalDistro(error: unknown): string | null {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  const match = NOT_RUNNING_REFUSAL.exec(message)
  return (match?.[1] ?? match?.[2] ?? match?.[3])?.toLowerCase() ?? null
}

/** Only the stopped refusal: WSL said the distro is not running, rather than not answering. */
export function isWslDistroStoppedRefusal(error: unknown): boolean {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  const match = NOT_RUNNING_REFUSAL.exec(message)
  return match?.[1] !== undefined || match?.[3] !== undefined
}
