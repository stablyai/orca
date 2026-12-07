/** True for non-web scheme text that is prose or a search operator (e.g. `TypeError: …`, `site:github.com orca`) rather than an authority, host:port, data, or mailto URI. */
export function isSearchableUnknownSchemeInput(trimmed: string, parsed: URL): boolean {
  if (!trimmed.includes(' ') || parsed.href.startsWith(`${parsed.protocol}//`)) {
    return false
  }
  const afterScheme = trimmed.slice(trimmed.indexOf(':') + 1).replace(/[\t\n\r]/g, '')
  // Keep host:port, data, and mailto URIs out of search engines so internal hosts and payloads never leak.
  if (/^\d+(?:\s|%20)*(?:[/\\?#]|$)/i.test(afterScheme)) {
    return false
  }
  if (parsed.protocol === 'data:' && /^[^\s]*,/.test(afterScheme)) {
    return false
  }
  if (parsed.protocol === 'mailto:' && !/^\s/.test(afterScheme)) {
    return false
  }
  return true
}
