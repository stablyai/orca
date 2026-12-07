/** True for non-web scheme text that is prose or a search operator (e.g. `TypeError: …`, `site:github.com orca`) rather than an authority, host:port, userinfo, data, or mailto URI. */
export function isSearchableUnknownSchemeInput(trimmed: string, parsed: URL): boolean {
  if (!/\s/.test(trimmed) || parsed.href.startsWith(`${parsed.protocol}//`)) {
    return false
  }
  const afterScheme = trimmed.slice(trimmed.indexOf(':') + 1).replace(/[\t\n\r]/g, '')
  // Keep host:port, userinfo, data, and mailto URIs out of search engines so internal hosts and payloads never leak.
  if (/^\d+(?:\s|%[0-9a-f]{2}|[\u0080-\uffff])*(?:[/\\?#]|$)/i.test(afterScheme)) {
    return false
  }
  if (/^[^\s/?#]*@/.test(afterScheme)) {
    return false
  }
  if (parsed.protocol === 'data:') {
    return false
  }
  if (parsed.protocol === 'mailto:' && !/^\s/.test(afterScheme)) {
    return false
  }
  return true
}
