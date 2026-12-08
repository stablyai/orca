/** A paired machine's own WSL host, as this client reaches it: through that machine, never directly.
 *  Its id names both, so it never collides with a server this client paired with itself. */
export type RelayedWslHostTarget = {
  /** The paired machine's environment id on this client. */
  pairedEnvironmentId: string
  /** The WSL host's environment id on the paired machine. */
  hostEnvironmentId: string
}

const PREFIX = 'relayed-wsl:'

export function toRelayedWslHostEnvironmentId(target: RelayedWslHostTarget): string {
  return `${PREFIX}${encodeURIComponent(target.pairedEnvironmentId)}:${encodeURIComponent(
    target.hostEnvironmentId
  )}`
}

/** Null for every other environment id, including a malformed relayed one. */
export function parseRelayedWslHostEnvironmentId(
  environmentId: string | null | undefined
): RelayedWslHostTarget | null {
  if (!environmentId?.startsWith(PREFIX)) {
    return null
  }
  const parts = environmentId.slice(PREFIX.length).split(':')
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return null
  }
  try {
    const pairedEnvironmentId = decodeURIComponent(parts[0])
    const hostEnvironmentId = decodeURIComponent(parts[1])
    return pairedEnvironmentId && hostEnvironmentId
      ? { pairedEnvironmentId, hostEnvironmentId }
      : null
  } catch {
    return null
  }
}

/** The envelope's executionHost the paired machine relays on: its own id for the WSL host. */
export function relayedWslExecutionHost(target: RelayedWslHostTarget): `runtime:${string}` {
  return `runtime:${encodeURIComponent(target.hostEnvironmentId)}`
}

/** A relayed WSL host's OS: Linux by construction, since only WSL rows mint its id. Its paired
 *  machine never relays the host's status to this client, so no status entry ever names it. */
export function relayedWslHostPlatform(environmentId: string): 'linux' | null {
  return parseRelayedWslHostEnvironmentId(environmentId) ? 'linux' : null
}

/** Whether this id names a WSL host relayed through one of these machines. */
export function isRelayedThroughAny(
  environmentId: string,
  machineIds: ReadonlySet<string>
): boolean {
  const target = parseRelayedWslHostEnvironmentId(environmentId)
  return target !== null && machineIds.has(target.pairedEnvironmentId)
}
