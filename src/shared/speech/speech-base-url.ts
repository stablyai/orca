/** Parses a speech provider's base URL; `path` has no trailing slash. */
export function parseSpeechBaseUrl(baseUrl: string, example: string): { url: URL; path: string } {
  let url: URL
  try {
    url = new URL(baseUrl.trim())
  } catch {
    throw new Error(`Enter a full base URL, such as ${example}`)
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('The base URL must start with https:// or http://')
  }
  // fetch refuses these, and its error would echo the password.
  if (url.username || url.password) {
    throw new Error('Put the key in the API Key field, not in the base URL')
  }
  // A linear scan: /\/+$/ backtracks quadratically on long slash runs, and this runs per keystroke.
  const pathname = url.pathname
  let end = pathname.length
  while (end > 0 && pathname[end - 1] === '/') {
    end--
  }
  return { url, path: pathname.slice(0, end) }
}

/** Whether a saved key may be reused: both base URLs must reach the same valid endpoint. */
export function isSameSpeechEndpoint(
  transcriptionUrl: (baseUrl: string) => string,
  savedBaseUrl: string,
  baseUrl: string
): boolean {
  try {
    return transcriptionUrl(savedBaseUrl) === transcriptionUrl(baseUrl)
  } catch {
    return false
  }
}
