import { readFile } from 'node:fs/promises'
import { networkInterfaces } from 'node:os'
import { join } from 'node:path'

const WILDCARD_BIND_HOSTS = new Set(['0.0.0.0', '::', '::0', '[::]', '*'])
export const QUIBO_SETTINGS_FILE = 'quibo-settings.json'

function sanitize(raw: unknown): string | undefined {
  if (typeof raw !== 'string') {
    return undefined
  }
  const host = raw.trim()
  if (!host || /\s/.test(host) || WILDCARD_BIND_HOSTS.has(host.toLowerCase())) {
    return undefined
  }
  return host
}

/** Reads runtimeBindHost from <userData>/quibo-settings.json; missing or invalid files give undefined. */
export async function readPersistedRuntimeBindHost(
  userDataPath: string | undefined
): Promise<string | undefined> {
  if (!userDataPath) {
    return undefined
  }
  try {
    const parsed: unknown = JSON.parse(
      await readFile(join(userDataPath, QUIBO_SETTINGS_FILE), 'utf8')
    )
    return parsed && typeof parsed === 'object'
      ? sanitize((parsed as { runtimeBindHost?: unknown }).runtimeBindHost)
      : undefined
  } catch {
    return undefined
  }
}

function localAddresses(): Set<string> {
  const out = new Set<string>()
  for (const list of Object.values(networkInterfaces())) {
    for (const entry of list ?? []) {
      out.add(entry.address)
    }
  }
  return out
}

/**
 * The desktop runtime's pinned bind host: QUIBO_RUNTIME_BIND_HOST, else the persisted Quibo setting.
 * Wildcards are rejected. An IP not on this machine yet (e.g. Tailscale still starting at login)
 * falls back to loopback rather than all interfaces, so the app never widens exposure.
 */
export async function resolveQuiboRuntimeBindHost(
  env: Record<string, string | undefined> = process.env,
  userDataPath?: string,
  addresses: () => Set<string> = localAddresses
): Promise<string | undefined> {
  const host =
    sanitize(env.QUIBO_RUNTIME_BIND_HOST) ?? (await readPersistedRuntimeBindHost(userDataPath))
  if (!host) {
    return undefined
  }
  if (/^[0-9.]+$/.test(host) && host !== '127.0.0.1' && !addresses().has(host)) {
    return '127.0.0.1'
  }
  return host
}
