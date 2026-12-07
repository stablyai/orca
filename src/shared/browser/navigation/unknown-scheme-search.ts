const SEARCH_OPERATOR_PROTOCOLS = new Set([
  'site:',
  'cache:',
  'link:',
  'related:',
  'inurl:',
  'intitle:',
  'from:',
  'to:'
])

/** True for non-web scheme text that is prose or a search operator (e.g. `TypeError: …`, `site:https://github.com orca`) rather than an authority, host:port, userinfo, wrapped URL, query deep link, or data URI. */
export function isSearchableUnknownSchemeInput(trimmed: string, parsed: URL): boolean {
  if (!/\s/.test(trimmed) || parsed.href.startsWith(`${parsed.protocol}//`)) {
    return false
  }
  const afterScheme = trimmed.slice(trimmed.indexOf(':') + 1).replace(/[\t\n\r]/g, '')
  if (
    /^\d+(?:[\s\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]|%[0-9a-f]{2})*(?:[/\\?#]|$)/i.test(
      afterScheme
    )
  ) {
    return false
  }
  if (SEARCH_OPERATOR_PROTOCOLS.has(parsed.protocol)) {
    return true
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
