export type RemoteChatImageUrl = {
  kind: 'https' | 'http'
  url: string
  /** Normalized ASCII/punycode host (plus non-default port); never includes path, query, or credentials. */
  displayHost: string
}

/**
 * Classify a chat/markdown image source that would trigger a remote HTTP(S) fetch.
 * Returns null for local files, data:/blob: inline images, and Orca internal schemes.
 */
export function classifyRemoteChatImageUrl(rawSrc: string | undefined): RemoteChatImageUrl | null {
  const trimmed = rawSrc?.trim()
  if (!trimmed) {
    return null
  }
  const candidate = trimmed.startsWith('//') ? `https:${trimmed}` : trimmed
  if (!/^https?:/i.test(candidate)) {
    return null
  }
  let parsed: URL
  try {
    parsed = new URL(candidate)
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return null
  }
  const displayHost = parsed.host
  if (!displayHost) {
    return null
  }
  return {
    kind: parsed.protocol === 'https:' ? 'https' : 'http',
    url: parsed.href,
    displayHost
  }
}
