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

/**
 * Classify an `image-ref` block's effective remote source.
 * Inspects `block.url` when non-empty (including protocol-relative `//`), otherwise inspects
 * `block.path` only for explicit `http:`/`https:` schemes (never bare `//` local/UNC paths).
 */
export function classifyRemoteImageRefBlock(
  block: { url?: string; path?: string } | undefined
): RemoteChatImageUrl | null {
  const url = block?.url?.trim()
  if (url) {
    return classifyRemoteChatImageUrl(url)
  }
  const path = block?.path?.trim()
  if (!path || !/^https?:/i.test(path)) {
    return null
  }
  return classifyRemoteChatImageUrl(path)
}

const sessionApprovedRemoteImageUrls = new Set<string>()

export function approveRemoteChatImageUrl(url: string): void {
  if (/^https:/i.test(url)) {
    sessionApprovedRemoteImageUrls.add(url)
  }
}

export function isApprovedRemoteChatImageUrl(url: string): boolean {
  return sessionApprovedRemoteImageUrls.has(url)
}

export function clearApprovedRemoteChatImageUrlsForTest(): void {
  sessionApprovedRemoteImageUrls.clear()
}
