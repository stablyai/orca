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

const OBFUSCATED_SEPARATOR =
  '(?:[\\s\\u00ad\\u200b-\\u200f\\u202a-\\u202e\\u2060-\\u2064\\ufeff]|%[0-9a-f]{2})*'
const PORT_GUARD_PATTERN = new RegExp(`^\\d+${OBFUSCATED_SEPARATOR}(?:[/\\\\?#]|$)`, 'i')
const AUTHORITY_HOST = '(?:[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?\\.?|\\[[0-9a-f:.]+\\])'
const AUTHORITY_HOST_PATTERN = new RegExp(
  `^${AUTHORITY_HOST}(?::\\d+(?:${OBFUSCATED_SEPARATOR}$|\\s)|${OBFUSCATED_SEPARATOR}$)`,
  'i'
)

function hasUserinfoAuthority(afterScheme: string): boolean {
  if (/^[^\s/?#]*@/.test(afterScheme)) {
    return true
  }
  // Colon-prefixed prose separates its body with whitespace (`Note: email alice@example.com`), whereas credentials start immediately after `:`.
  if (/^\s/.test(afterScheme)) {
    return false
  }
  const delimiterIndex = afterScheme.search(/[/\\?#]/)
  const authority = delimiterIndex === -1 ? afterScheme : afterScheme.slice(0, delimiterIndex)
  const atIndex = authority.lastIndexOf('@')
  if (atIndex === -1) {
    return false
  }
  return AUTHORITY_HOST_PATTERN.test(authority.slice(atIndex + 1))
}

/** True for non-web scheme text that is prose or a search operator (e.g. `TypeError: …`, `site:https://github.com orca`) rather than an authority, host:port, userinfo, wrapped URL, query deep link, or data URI. */
export function isSearchableUnknownSchemeInput(trimmed: string, parsed: URL): boolean {
  if (!/\s/.test(trimmed) || parsed.href.startsWith(`${parsed.protocol}//`)) {
    return false
  }
  const afterScheme = trimmed.slice(trimmed.indexOf(':') + 1).replace(/[\t\n\r]/g, '')
  if (PORT_GUARD_PATTERN.test(afterScheme)) {
    return false
  }
  if (SEARCH_OPERATOR_PROTOCOLS.has(parsed.protocol)) {
    return true
  }
  if (hasUserinfoAuthority(afterScheme)) {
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
