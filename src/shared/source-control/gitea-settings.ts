export type GiteaGlobalSettings = {
  /** Trusted Gitea/Forgejo server URL (e.g. https://git.company.com) used when ORCA_GITEA_API_BASE_URL is unset. */
  giteaApiBaseUrl?: string | null
}

export function normalizeGiteaApiBaseUrlSetting(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }
  const trimmed = value.trim()
  if (!trimmed) {
    return null
  }
  try {
    const parsed = new URL(trimmed)
    if (
      (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
      parsed.username ||
      parsed.password
    ) {
      return null
    }
    const pathname = parsed.pathname.replace(/\/+$/, '')
    return `${parsed.origin}${pathname}`
  } catch {
    return null
  }
}
