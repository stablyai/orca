import {
  isEligibleLocalCertificateHost,
  isWildcardBindHost,
  redactKagiSessionToken
} from './navigation/browser-url'

// Chromium emits icon updates only when the URL list changes; rendering and navigation listeners must share origin/icon rules.

function isInlineFavicon(faviconUrl: string | null | undefined): boolean {
  return faviconUrl?.startsWith('data:image/') ?? false
}

/** A page can swap inline icons (a badge, an animation) several times a second, so a swap alone is not worth saving. */
export function areInlineFavicons(
  previous: string | null | undefined,
  next: string | null | undefined
): boolean {
  return isInlineFavicon(previous) && isInlineFavicon(next)
}

export function displayableFaviconUrl(faviconUrl: string | null | undefined): string | null {
  const trimmed = faviconUrl?.trim()
  if (!trimmed) {
    return null
  }
  // Why not a plain `data:` check: Chromium reports `data:,` for a page that declares no icon.
  if (isInlineFavicon(trimmed)) {
    return trimmed
  }
  try {
    const url = new URL(trimmed)
    return url.protocol === 'http:' || url.protocol === 'https:'
      ? redactKagiSessionToken(trimmed)
      : null
  } catch {
    return null
  }
}

export function pickDisplayableFaviconUrl(favicons: readonly string[] | undefined): string | null {
  // Skip sentinel/non-web entries even when a later favicon is usable.
  for (const candidate of favicons ?? []) {
    const displayable = displayableFaviconUrl(candidate)
    if (displayable) {
      return displayable
    }
  }
  return null
}

// Session-tab rows resend whole on every change, so a page's inline data: icon must not grow them.
export const MAX_REMOTE_TAB_FAVICON_URL_LENGTH = 2048
// URL serializes [::ffff:127.0.0.1] as [::ffff:7f00:1].
const IPV4_MAPPED_LOOPBACK = /^\[::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}\]$/i

/** The favicon a host publishes for a remote client, which loads it from its own network. */
export function remoteTabFaviconUrl(faviconUrl: string | null | undefined): string | null {
  const displayable = displayableFaviconUrl(faviconUrl)
  if (!displayable || displayable.length > MAX_REMOTE_TAB_FAVICON_URL_LENGTH) {
    return null
  }
  if (displayable.startsWith('data:')) {
    return displayable
  }
  // The host's loopback names a different machine on the client.
  const hostname = new URL(displayable).hostname
  return isWildcardBindHost(hostname) ||
    isEligibleLocalCertificateHost(hostname) ||
    IPV4_MAPPED_LOOPBACK.test(hostname)
    ? null
    : displayable
}

// A page may draw its icon as a large inline image, such as an unread badge; the guest shrinks it to the tab limit.
const MAX_GUEST_READ_INLINE_FAVICON_LENGTH = 64 * 1024

export type ClientTabFavicon = { url: string } | { guestReadUrl: string }

/** A directly loadable icon, or a dropped same-origin or over-long inline one only the guest itself can read. */
export function clientTabFavicon(
  favicons: readonly string[] | undefined,
  pageUrl: string | null | undefined
): ClientTabFavicon | null {
  const pageOrigin = faviconOrigin(pageUrl)
  let guestReadUrl: string | null = null
  for (const candidate of favicons ?? []) {
    const displayable = displayableFaviconUrl(candidate)
    if (!displayable) {
      continue
    }
    const remote = remoteTabFaviconUrl(displayable)
    if (remote) {
      return { url: remote }
    }
    // The guest reads through the page's own route, so the client's loopback is never contacted.
    const guestCanRead = displayable.startsWith('data:')
      ? displayable.length <= MAX_GUEST_READ_INLINE_FAVICON_LENGTH
      : displayable.length <= MAX_REMOTE_TAB_FAVICON_URL_LENGTH &&
        faviconOrigin(displayable) === pageOrigin
    if (!guestReadUrl && pageOrigin !== null && guestCanRead) {
      guestReadUrl = displayable
    }
  }
  return guestReadUrl ? { guestReadUrl } : null
}

const GUEST_FAVICON_DATA_URL_PREFIX = 'data:image/png;base64,'
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

/** The guest's answer is untrusted: only a ≤32px PNG inside the tab limit is accepted. */
export function validatedGuestFaviconDataUrl(answer: unknown): string | null {
  if (
    typeof answer !== 'string' ||
    answer.length > MAX_REMOTE_TAB_FAVICON_URL_LENGTH ||
    !answer.startsWith(GUEST_FAVICON_DATA_URL_PREFIX)
  ) {
    return null
  }
  const base64 = answer.slice(GUEST_FAVICON_DATA_URL_PREFIX.length)
  if (base64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
    return null
  }
  let binary: string
  try {
    binary = atob(base64)
  } catch {
    return null
  }
  // Signature, then the IHDR chunk carrying width and height.
  if (
    binary.length < 33 ||
    PNG_SIGNATURE.some((byte, index) => binary.charCodeAt(index) !== byte)
  ) {
    return null
  }
  if (binary.slice(12, 16) !== 'IHDR') {
    return null
  }
  const dimension = (offset: number): number =>
    (binary.charCodeAt(offset) << 24) |
    (binary.charCodeAt(offset + 1) << 16) |
    (binary.charCodeAt(offset + 2) << 8) |
    binary.charCodeAt(offset + 3)
  const width = dimension(16)
  const height = dimension(20)
  return width >= 1 && width <= 32 && height >= 1 && height <= 32 ? answer : null
}

function faviconOrigin(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) {
    return null
  }
  try {
    const url = new URL(rawUrl)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin : null
  } catch {
    return null
  }
}

// Clear icons for non-site destinations, but keep restored icons when the attached guest’s origin is still unknown.
export function browserNavigationLeavesFaviconOrigin(
  fromUrl: string | null | undefined,
  toUrl: string | null | undefined
): boolean {
  const to = faviconOrigin(toUrl)
  if (to === null) {
    return true
  }
  const from = faviconOrigin(fromUrl)
  if (from === null) {
    return false
  }
  return from !== to
}
