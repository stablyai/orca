const CANONICAL_STREAMABLE_HTTP_TYPES = new Set(['http', 'streamable-http'])
const ALIAS_STREAMABLE_HTTP_TYPES = new Set([
  'http',
  'streamable-http',
  'streamablehttp',
  'streamable_http'
])

/** Recognizes Streamable HTTP transport names, optionally accepting camelCase/snake_case aliases. */
export function isStreamableHttpTransport(
  type: unknown,
  options?: { allowAliases?: boolean }
): boolean {
  if (typeof type !== 'string') {
    return false
  }
  const normalized = type.trim().toLowerCase()
  return (options?.allowAliases ? ALIAS_STREAMABLE_HTTP_TYPES : CANONICAL_STREAMABLE_HTTP_TYPES).has(
    normalized
  )
}
