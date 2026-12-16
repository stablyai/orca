// Keeps only web/mailto links in local-connector replies; unwraps local/non-web links without host paths.
import { getMarkdownFenceRanges } from './markdown-fence-scanner'
import { replaceInlineCodeSpans } from './markdown-inline-code-spans'
import { replaceInlineLinks } from './markdown-inline-links'

const WEB_LINK_PROTOCOL_RE = /^(?:https?:\/\/|mailto:)/i
const FILE_SCHEME_RE = /^file:(?:\/\/(?:localhost)?)?/i
const FILE_AUTOLINK_RE = /<(file:\/\/[^\s<>]+)>/gi
const CODE_PLACEHOLDER_RE = /\uE000CODE(\d+)\uE001/g

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function normalizePath(target: string): string {
  const withoutScheme = target.trim().replace(FILE_SCHEME_RE, '')
  const withoutSuffix = withoutScheme.replace(/[?#].*$/, '')
  return safeDecode(withoutSuffix).replace(/\\/g, '/').replace(/\/+$/, '')
}

function fileNameFromTarget(target: string): string {
  const normalized = normalizePath(target)
  const slash = normalized.lastIndexOf('/')
  return (slash !== -1 ? normalized.slice(slash + 1) : normalized) || normalized
}

function isPathLikeLabel(label: string, target: string): boolean {
  const trimmed = label
    .trim()
    .replace(/^`+|`+$/g, '')
    .trim()
  if (!trimmed) {
    return true
  }
  if (FILE_SCHEME_RE.test(trimmed)) {
    return true
  }
  const normalizedLabel = normalizePath(trimmed)
  const normalizedTarget = normalizePath(target)
  return normalizedLabel.includes('/') && normalizedLabel === normalizedTarget
}

function unwrapOutsideFences(segment: string): string {
  const codeSpans: string[] = []
  let text = replaceInlineCodeSpans(segment, (_code, rawSpan) => {
    const idx = codeSpans.length
    codeSpans.push(rawSpan)
    return `\uE000CODE${idx}\uE001`
  })
  const restore = (value: string): string =>
    value.replace(CODE_PLACEHOLDER_RE, (_m, i: string) => codeSpans[Number(i)] ?? '')

  text = replaceInlineLinks(
    text,
    (label, url, rawUrl, isImage) => {
      if (WEB_LINK_PROTOCOL_RE.test(url)) {
        return `${isImage ? '!' : ''}[${label}](${rawUrl})`
      }
      const restoredLabel = restore(label)
      return isPathLikeLabel(restoredLabel, url) ? fileNameFromTarget(url) : label
    },
    { includeImages: true, allowEmptyLabel: true }
  )
  text = text.replace(FILE_AUTOLINK_RE, (_match, url: string) => fileNameFromTarget(url))
  return restore(text)
}

/** Unwraps non-web Markdown links and `<file://...>` autolinks outside fenced code blocks and code spans. */
export function unwrapLocalLinks(markdown: string): string {
  if (!markdown.includes('](') && !/file:\/\//i.test(markdown)) {
    return markdown
  }
  const ranges = getMarkdownFenceRanges(markdown)
  if (ranges.length === 0) {
    return unwrapOutsideFences(markdown)
  }
  const parts: string[] = []
  let cursor = 0
  for (const [start, end] of ranges) {
    if (start > cursor) {
      parts.push(unwrapOutsideFences(markdown.slice(cursor, start)))
    }
    parts.push(markdown.slice(start, end))
    cursor = end
  }
  if (cursor < markdown.length) {
    parts.push(unwrapOutsideFences(markdown.slice(cursor)))
  }
  return parts.join('')
}
