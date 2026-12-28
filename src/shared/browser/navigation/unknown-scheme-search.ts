import { isHttpDefaultLocalHostname } from './http-default-local-host'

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
const HOST_LABEL = '[a-z0-9](?:[a-z0-9_-]*[a-z0-9])?'
const IPV4_HOST = '(?:\\d{1,3}\\.){3}\\d{1,3}'
const DOTTED_DOMAIN_HOST = `(?:${HOST_LABEL}\\.)+(?=[a-z0-9_-]*[a-z])${HOST_LABEL}\\.?`
const PORT_HOST = `(?:${HOST_LABEL}(?:\\.${HOST_LABEL})*\\.?|\\[[0-9a-f:.]+\\])`
// Spaced userinfo must end at an explicit network host (domain, IPv4, localhost, IPv6, or host:port) so prose like `TypeError:cannot resolve @scope/pkg` stays searchable.
const AUTHORITY_HOST_PATTERN = new RegExp(
  `^(?:${DOTTED_DOMAIN_HOST}|${IPV4_HOST}|localhost|\\[[0-9a-f:.]+\\]|${PORT_HOST}:\\d+)${OBFUSCATED_SEPARATOR}$`,
  'i'
)

const LONE_WORD_OPERATOR_PROTOCOLS = new Set(['inurl:', 'intitle:'])
const LONE_WORD_PATTERN = /^[^\s:/?#\\@.%]+$/
// The final label starts with a letter, so no IPv4 spelling (`10.0.0.0x1`) passes as a domain.
const LONE_DOMAIN_PATTERN = new RegExp(
  `^(?:[\\w.+-]+@)?((?:${HOST_LABEL}\\.)+[a-z][a-z0-9-]*)\\.?(?:/[^\\s:?#\\\\@%]*)?$`,
  'i'
)
const PRIVATE_DOMAIN_PATTERN = /\.(?:internal|lan|home|home\.arpa|corp|intranet)$/

// Unspaced operands may be private addresses or credentials, which must never reach a search engine.
function isSearchableLoneOperator(protocol: string, operand: string): boolean {
  if (LONE_WORD_OPERATOR_PROTOCOLS.has(protocol) && LONE_WORD_PATTERN.test(operand)) {
    return true
  }
  const host = LONE_DOMAIN_PATTERN.exec(operand)?.[1]?.toLowerCase()
  return (
    host !== undefined && !isHttpDefaultLocalHostname(host) && !PRIVATE_DOMAIN_PATTERN.test(host)
  )
}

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
  if (parsed.href.startsWith(`${parsed.protocol}//`)) {
    return false
  }
  const afterScheme = trimmed.slice(trimmed.indexOf(':') + 1).replace(/[\t\n\r]/g, '')
  if (PORT_GUARD_PATTERN.test(afterScheme)) {
    return false
  }
  const spaced = /\s/.test(trimmed)
  if (SEARCH_OPERATOR_PROTOCOLS.has(parsed.protocol)) {
    return spaced || isSearchableLoneOperator(parsed.protocol, afterScheme)
  }
  if (!spaced) {
    return false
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
