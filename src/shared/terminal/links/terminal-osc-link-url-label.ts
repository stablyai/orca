import { extractTerminalHttpLinks } from './terminal-http-url-extraction'

const HTTP_SCHEME_PREFIX = /^https?:\/\//i

export function startsWithHttpScheme(text: string): boolean {
  return HTTP_SCHEME_PREFIX.test(text)
}

function normalizeHttpUri(uri: string): string | null {
  try {
    const parsed = new URL(uri)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.toString() : null
  } catch {
    return null
  }
}

/**
 * Length of the URL at the start of an OSC 8 label whose text is its own target URI, when trailing
 * prose was wrapped into the hyperlink too; null when the whole label should stay linked.
 */
export function oscLinkUrlLabelLength(label: string, uri: string): number | null {
  if (!startsWithHttpScheme(label)) {
    return null
  }
  const [first] = extractTerminalHttpLinks(label)
  if (!first || first.startIndex !== 0 || first.endIndex >= label.length) {
    return null
  }
  // Labels that differ from their target stay intact: the emitter chose that text deliberately.
  return normalizeHttpUri(uri) === first.url ? first.endIndex : null
}
