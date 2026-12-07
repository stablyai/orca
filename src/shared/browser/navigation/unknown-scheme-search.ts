/** True for non-web scheme text that is prose or a search operator (e.g. `TypeError: …`, `site:github.com orca`) rather than an authority, host:port, userinfo, wrapped URL, query deep link, or data URI. */
export function isSearchableUnknownSchemeInput(trimmed: string, parsed: URL): boolean {
  if (!/\s/.test(trimmed) || parsed.href.startsWith(`${parsed.protocol}//`)) {
    return false
  }
  const afterScheme = trimmed.slice(trimmed.indexOf(':') + 1).replace(/[\t\n\r]/g, '')
  // Keep host:port, userinfo, wrapped URLs, query deep links, and data URIs out of search engines so internal hosts and payloads never leak.
  if (/^\d+(?:[\s\u0080-\uffff]|%[0-9a-f]{2})*(?:[/\\?#]|$)/i.test(afterScheme)) {
    return false
  }
  if (/^[^\s/?#]*@/.test(afterScheme)) {
    return false
  }
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(afterScheme)) {
    return false
  }
  if (/^[^\s?#]*\?[^\s]*=/.test(afterScheme)) {
    return false
  }
  if (parsed.protocol === 'data:') {
    return false
  }
  return true
}
