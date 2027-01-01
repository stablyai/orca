import {
  buildConfiguredProxyEnv,
  normalizeProxyBypassRules,
  normalizeProxyUrl,
  type NetworkProxySettings,
  type ProxyUrlFailureCode
} from './network-proxy'

/** Host-local, per-project outbound proxy. Empty URL means the project inherits the global proxy. */
export type ProjectProxySettings = {
  httpProxyUrl: string
  httpProxyBypassRules: string
}

export type NormalizeProjectProxySettingsResult =
  | { ok: true; settings: ProjectProxySettings; configured: boolean }
  | { ok: false; code: ProxyUrlFailureCode; message: string }

/** Validates a project proxy with the same rules as the global proxy setting. */
export function normalizeProjectProxySettings(input: {
  httpProxyUrl?: string | null
  httpProxyBypassRules?: string | null
}): NormalizeProjectProxySettingsResult {
  const rawUrl = typeof input.httpProxyUrl === 'string' ? input.httpProxyUrl.trim() : ''
  if (!rawUrl) {
    // Bypass rules have no meaning without a proxy URL; clearing the URL clears the project override.
    return {
      ok: true,
      settings: { httpProxyUrl: '', httpProxyBypassRules: '' },
      configured: false
    }
  }
  const url = normalizeProxyUrl(rawUrl)
  if (!url.ok) {
    return { ok: false, code: url.code, message: url.message }
  }
  return {
    ok: true,
    settings: {
      httpProxyUrl: url.value,
      httpProxyBypassRules: normalizeProxyBypassRules(input.httpProxyBypassRules ?? '')
    },
    configured: true
  }
}

export function projectProxyToNetworkSettings(
  settings: ProjectProxySettings | null | undefined
): NetworkProxySettings | null {
  const url = settings?.httpProxyUrl?.trim()
  if (!url) {
    return null
  }
  return { httpProxyUrl: url, httpProxyBypassRules: settings?.httpProxyBypassRules ?? '' }
}

/**
 * Project proxy variables for child processes. Throws when a saved project URL is invalid so the
 * launch fails loudly instead of silently falling back to the global proxy.
 */
export function projectProxyEnv(
  settings: ProjectProxySettings | null | undefined
): Record<string, string> {
  const network = projectProxyToNetworkSettings(settings)
  if (!network) {
    return {}
  }
  const normalized = normalizeProxyUrl(network.httpProxyUrl)
  if (!normalized.ok || !normalized.value) {
    throw new Error(
      normalized.ok ? 'Project proxy URL is empty.' : `Project proxy: ${normalized.message}`
    )
  }
  return buildConfiguredProxyEnv({
    httpProxyUrl: normalized.value,
    httpProxyBypassRules: network.httpProxyBypassRules
  })
}

/** A configured project proxy replaces the global proxy; projects without one inherit it. */
export function preferProjectProxy(
  projectProxy: ProjectProxySettings | null | undefined,
  globalSettings: NetworkProxySettings | null | undefined
): NetworkProxySettings | undefined {
  return projectProxyToNetworkSettings(projectProxy) ?? globalSettings ?? undefined
}
