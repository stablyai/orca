import { NEVER_EXTERNAL_APP_PROTOCOLS } from '../../browser/prompts/browser-external-app'
import { PROSE_URL_AFTER_SCHEME_SOURCE } from '../../text/prose-url-boundary'

type ParsedTerminalAppSchemeLink = {
  url: string
  startIndex: number
  endIndex: number
}

const URL_SCHEME = /^[a-z][a-z0-9+.-]*$/
// Why: a scheme glued to a word or to another url (`xs3://`, `?u=s3://`) does not start a link.
const GLUED_BEFORE_SCHEME = /[\w+.\-/=?&%#@:]/

/** The setting's schemes that may become links: lowercase, valid, and never a web or internal scheme. */
export function normalizeTerminalAllowedLinkSchemes(
  schemes: readonly string[] | undefined
): string[] {
  const normalized = (schemes ?? [])
    .map((scheme) =>
      scheme
        .trim()
        .toLowerCase()
        .replace(/:(\/\/)?$/, '')
    )
    .filter((scheme) => URL_SCHEME.test(scheme) && !NEVER_EXTERNAL_APP_PROTOCOLS.has(`${scheme}:`))
  return [...new Set(normalized)]
}

/** Plain-text `scheme://…` urls whose scheme the user allowed, such as `s3://my-bucket/prefix/`. */
export function extractTerminalAppSchemeLinks(
  lineText: string,
  allowedSchemes: readonly string[] | undefined
): ParsedTerminalAppSchemeLink[] {
  const schemes = normalizeTerminalAllowedLinkSchemes(allowedSchemes)
  if (schemes.length === 0 || !lineText.includes('://')) {
    return []
  }
  const pattern = new RegExp(
    String.raw`(?:${schemes.map((scheme) => scheme.replace(/[.+]/g, '\\$&')).join('|')}):\/\/` +
      PROSE_URL_AFTER_SCHEME_SOURCE,
    'giu'
  )
  const links: ParsedTerminalAppSchemeLink[] = []
  for (const match of lineText.matchAll(pattern)) {
    const startIndex = match.index
    if (
      (startIndex > 0 && GLUED_BEFORE_SCHEME.test(lineText[startIndex - 1])) ||
      !URL.canParse(match[0])
    ) {
      continue
    }
    links.push({ url: match[0], startIndex, endIndex: startIndex + match[0].length })
  }
  return links
}
