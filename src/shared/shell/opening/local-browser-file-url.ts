/** Web-document extensions that desktop browsers safely preview when opened via `file:`. */
export const SAFE_EXTERNAL_LOCAL_BROWSER_FILE_EXTENSIONS: ReadonlySet<string> = new Set([
  '.html',
  '.htm',
  '.xhtml',
  '.mhtml',
  '.mht',
  '.svg',
  '.pdf'
])

/** True when a local path's final filename has an allowlisted web-document extension. */
export function hasSafeExternalLocalBrowserFileExtension(filePath: string): boolean {
  if (!filePath || filePath.includes('\0')) {
    return false
  }
  const normalized = filePath.replaceAll('\\', '/')
  if (normalized.endsWith('/')) {
    return false
  }
  const base = normalized.slice(normalized.lastIndexOf('/') + 1)
  // Reject empty names, Windows ADS (`name:stream`), trailing dots/spaces, and bare dotfiles (`.html`).
  if (!base || base.includes(':') || /[. ]$/.test(base)) {
    return false
  }
  const lastDot = base.lastIndexOf('.')
  if (lastDot <= 0) {
    return false
  }
  return SAFE_EXTERNAL_LOCAL_BROWSER_FILE_EXTENSIONS.has(base.slice(lastDot).toLowerCase())
}

/**
 * Normalize a local `file:` URL for opening in the system default browser.
 * Rejects non-`file:` schemes, remote/UNC hosts, device paths, directories, and non-allowlisted extensions.
 */
export function normalizeExternalLocalBrowserFileUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim()
  if (!trimmed) {
    return null
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  if (parsed.protocol !== 'file:') {
    return null
  }
  if (parsed.hostname && parsed.hostname !== 'localhost') {
    return null
  }
  let decodedPathname: string
  try {
    decodedPathname = decodeURIComponent(parsed.pathname)
  } catch {
    return null
  }
  // Four-slash URIs (`file:////host/share/index.html`) or encoded backslashes resolve to UNC/device paths.
  if (
    !decodedPathname ||
    decodedPathname.includes('\0') ||
    decodedPathname.startsWith('//') ||
    decodedPathname.includes('\\')
  ) {
    return null
  }
  if (!hasSafeExternalLocalBrowserFileExtension(decodedPathname)) {
    return null
  }
  return parsed.toString()
}
