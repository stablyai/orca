const WILDCARD_BIND_HOSTS = new Set(['0.0.0.0', '::', '::0', '[::]', '*'])

/**
 * Reads an optional operator-configured bind host for the desktop runtime RPC server
 * (for example, a Tailscale interface IP such as 100.110.82.11).
 * Wildcard hosts (0.0.0.0 / ::) are rejected so desktop launches never expose unpinned all-interface listeners.
 */
export function resolveQuiboRuntimeBindHost(
  env: Record<string, string | undefined> = process.env
): string | undefined {
  const raw = env.QUIBO_RUNTIME_BIND_HOST?.trim()
  if (!raw) {
    return undefined
  }
  if (/\s/.test(raw) || WILDCARD_BIND_HOSTS.has(raw.toLowerCase())) {
    return undefined
  }
  return raw
}
