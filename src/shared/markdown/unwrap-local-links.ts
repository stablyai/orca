// Keeps only web/mailto links in local-connector replies; unwraps local/non-web links without host paths.
import { getMarkdownFenceRanges } from './markdown-fence-scanner'
import { replaceInlineCodeSpans } from './markdown-inline-code-spans'
import { balancedOpenings, replaceInlineLinks } from './markdown-inline-links'
import { fileLinkFragmentIndex, parseFileLinkLocation } from '../file-links/file-link-location'
import { decodeURIComponentOrOriginal } from '../text/lenient-uri-decoding'

const MAX_NESTING_PASSES = 4
const WEB_LINK_PROTOCOL_RE = /^(?:https?:\/\/|mailto:)/i
const FILE_SCHEME_RE = /^(?:file:(?:\/\/(?:localhost)?)?|sandbox:(?:\/\/)?(?=\/(?!\/)))/i
const WINDOWS_DRIVE_PREFIX_RE = /^\/([A-Za-z]:(?:\/|$))/
const FILE_AUTOLINK_RE = /<((?:file:\/\/|sandbox:(?:\/\/)?\/(?!\/))[^\s<>]+)>/gi
const LITERAL_FILE_AUTOLINK_RE = /<((?:file:|sandbox:(?:\/\/)?\/(?!\/))[^\s<>]+)>/gi
const LOCAL_URI_LABEL_RE =
  /^(\s*)((?:file:(?=[^\s<>\uE000])|sandbox:(?:\/\/)?\/(?![/\s<>\uE000]))[^<>\uE000]*)/i
const PRESERVED_PLACEHOLDER_RE = /\uE000KEEP(\d+)\uE001/g

function stripQueryAndHash(value: string): string {
  const q = value.indexOf('?')
  const h = fileLinkFragmentIndex(value)
  const cut = q === -1 ? h : h === -1 ? q : Math.min(q, h)
  return cut === -1 ? value : value.slice(0, cut)
}

function trimTrailingSlashes(value: string): string {
  let end = value.length
  while (end > 0 && value.charCodeAt(end - 1) === 47) {
    end -= 1
  }
  return end === value.length ? value : value.slice(0, end)
}

function trimOuterBackticks(value: string): string {
  let start = 0
  let end = value.length
  while (start < end && value.charCodeAt(start) === 96) {
    start += 1
  }
  while (end > start && value.charCodeAt(end - 1) === 96) {
    end -= 1
  }
  return start === 0 && end === value.length ? value : value.slice(start, end)
}

function normalizePath(target: string): string {
  const trimmed = target.trim()
  const unwrapped =
    trimmed.startsWith('<') && trimmed.endsWith('>') ? trimmed.slice(1, -1) : trimmed
  const withoutScheme = unwrapped.replace(FILE_SCHEME_RE, '')
  const withoutSuffix = stripQueryAndHash(withoutScheme)
  const decoded = decodeURIComponentOrOriginal(withoutSuffix).replaceAll('\\', '/')
  return trimTrailingSlashes(decoded.replace(WINDOWS_DRIVE_PREFIX_RE, '$1'))
}

function canonicalizeWindowsDrive(path: string): string {
  return /^[A-Za-z]:(?:\/|$)/.test(path) ? path[0]!.toLowerCase() + path.slice(1) : path
}

function fileNameFromTarget(target: string): string {
  const normalized = normalizePath(target)
  const slash = normalized.lastIndexOf('/')
  return (slash !== -1 ? normalized.slice(slash + 1) : normalized) || normalized
}

function isPathLikeLabel(label: string, target: string): boolean {
  const trimmed = trimOuterBackticks(label.trim()).trim()
  if (!trimmed) {
    return true
  }
  if (FILE_SCHEME_RE.test(trimmed)) {
    return true
  }
  const normalizedLabel = canonicalizeWindowsDrive(normalizePath(trimmed))
  const normalizedTarget = canonicalizeWindowsDrive(normalizePath(target))
  return (
    normalizedLabel.includes('/') &&
    (normalizedLabel === normalizedTarget ||
      normalizedLabel === parseFileLinkLocation(normalizedTarget)?.pathText)
  )
}

/** Bare Markdown destinations break on whitespace or unbalanced parens; keep `<...>` when needed. */
function needsAngleBrackets(rawUrl: string): boolean {
  if (/\s/.test(rawUrl)) {
    return true
  }
  let depth = 0
  for (let i = 0; i < rawUrl.length; i += 1) {
    const ch = rawUrl.charCodeAt(i)
    if (ch === 92) {
      i += 1
    } else if (ch === 40) {
      depth += 1
    } else if (ch === 41) {
      if (depth === 0) {
        return true
      }
      depth -= 1
    }
  }
  return depth !== 0
}

// Copyable text can look like a link, e.g. [tracking](001234). Keep its punctuation,
// but never expose a destination that looks like a local file, even when encoded.
function keepLiteralDestination(url: string): boolean {
  if (WEB_LINK_PROTOCOL_RE.test(url)) {
    return true
  }
  const decoded = decodeURIComponentOrOriginal(url).trim()
  // A period alone (e.g. in an order number) is not evidence of a host path.
  return !FILE_SCHEME_RE.test(decoded) && !/[/\\]|^[a-z]:|^sandbox:/i.test(decoded)
}

function unwrapFileAutolinks(text: string, literal: boolean): string {
  const pattern = literal ? LITERAL_FILE_AUTOLINK_RE : FILE_AUTOLINK_RE
  return text.replace(pattern, (_match, url: string) => fileNameFromTarget(url))
}

function maskLocalLabel(label: string): string {
  return label.replace(LOCAL_URI_LABEL_RE, (_, space: string, rawUri: string) => {
    const uri = rawUri.trimEnd()
    return space + fileNameFromTarget(uri) + rawUri.slice(uri.length)
  })
}

// The depth fallback only sees destinations. Mask paired URI prefixes before
// dropping those destinations, without touching web destinations or stashed code.
function maskOuterLabels(text: string): string {
  const ends = new Map<number, number>()
  for (const { index, destStart } of balancedOpenings(text)) {
    ends.set(index, destStart - 2)
  }
  return text.replace(
    /\[\s*(?:file:(?=[^\s<>\uE000])|sandbox:(?:\/\/)?\/(?![/\s<>\uE000]))[^[\]<>\uE000]*/gi,
    (raw, index: number) => {
      const end = ends.get(index)
      if (end === undefined) {
        return raw
      }
      const length = end - index
      return `[${maskLocalLabel(raw.slice(1, length))}${raw.slice(length)}`
    }
  )
}

function unwrapOutsideFences(segment: string, literal: boolean): string {
  const preserved: string[] = []
  const stash = (value: string): string => {
    const idx = preserved.length
    preserved.push(value)
    return `\uE000KEEP${idx}\uE001`
  }
  const restore = (value: string): string =>
    value.replace(PRESERVED_PLACEHOLDER_RE, (_m, i: string) => preserved[Number(i)] ?? '')

  let text = replaceInlineCodeSpans(segment, (_code, rawSpan) => stash(rawSpan))
  // Allow ordinary nesting to settle, but bound total scanning on hostile input.
  let budget = MAX_NESTING_PASSES * segment.length + (literal ? 64 * 1024 : 0)
  for (let pass = 0; literal ? budget >= text.length : pass < MAX_NESTING_PASSES; pass += 1) {
    budget -= text.length
    const next = replaceInlineLinks(
      text,
      (label, url, rawUrl, isImage, isAngle) => {
        if (literal ? keepLiteralDestination(url) : WEB_LINK_PROTOCOL_RE.test(url)) {
          const angle = literal ? isAngle : needsAngleBrackets(rawUrl)
          const destination = angle ? `<${rawUrl}>` : rawUrl
          // Only the label is a local URI here. Keep the copyable destination
          // and leave code spans (still masked) and ordinary web labels intact.
          const visible = literal ? maskLocalLabel(label) : label
          const raw = `${isImage ? '!' : ''}[${visible}](${destination})`
          if (literal) {
            return stash(restore(unwrapFileAutolinks(raw, literal)))
          }
          return isImage ? stash(restore(raw)) : raw
        }
        const restoredLabel = restore(label)
        return isPathLikeLabel(restoredLabel, url) ? fileNameFromTarget(url) : label
      },
      {
        includeImages: true,
        allowEmptyLabel: true,
        allowSpacedFileDestinations: true,
        scan: literal ? 'balanced' : undefined
      }
    )
    if (next === text) {
      return restore(unwrapFileAutolinks(text, literal))
    }
    text = next
  }
  if (literal) {
    // Preserve surrounding text, including inline code placeholders. Do not
    // expose an outer path just because an inner link consumed the budget.
    text = replaceInlineLinks(
      maskOuterLabels(text),
      (_, url, rawUrl, _image, angle) =>
        keepLiteralDestination(url) ? `](${angle ? `<${rawUrl}>` : rawUrl})` : ']',
      { scan: 'destinationsOnly', allowSpacedFileDestinations: true }
    )
  }
  return restore(unwrapFileAutolinks(text, literal))
}

/** Unwraps non-web Markdown links and `<file://...>` / `<sandbox:/...>` autolinks outside fenced code blocks and code spans. */
export function unwrapLocalLinks(
  markdown: string,
  mode: 'markdown' | 'literal' = 'markdown'
): string {
  const literal = mode === 'literal'
  if (!markdown.includes('](') && !/file:|sandbox:\//i.test(markdown)) {
    return markdown
  }
  const ranges = getMarkdownFenceRanges(markdown)
  if (ranges.length === 0) {
    return unwrapOutsideFences(markdown, literal)
  }
  const parts: string[] = []
  let cursor = 0
  for (const [start, end] of ranges) {
    if (start > cursor) {
      parts.push(unwrapOutsideFences(markdown.slice(cursor, start), literal))
    }
    parts.push(markdown.slice(start, end))
    cursor = end
  }
  if (cursor < markdown.length) {
    parts.push(unwrapOutsideFences(markdown.slice(cursor), literal))
  }
  return parts.join('')
}
