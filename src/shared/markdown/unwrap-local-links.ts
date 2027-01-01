// Keeps only web/mailto links in local-connector replies; unwraps local/non-web links without host paths.
import { getMarkdownFenceRanges } from './markdown-fence-scanner'
import { replaceInlineCodeSpans } from './markdown-inline-code-spans'
import { replaceInlineLinks } from './markdown-inline-links'
import { fileLinkFragmentIndex, parseFileLinkLocation } from '../file-links/file-link-location'
import { decodeURIComponentOrOriginal } from '../text/lenient-uri-decoding'

const MAX_NESTING_PASSES = 4
const WEB_LINK_PROTOCOL_RE = /^(?:https?:\/\/|mailto:)/i
const FILE_SCHEME_RE = /^(?:file:(?:\/\/(?:localhost)?)?|sandbox:(?:\/\/)?(?=\/(?!\/)))/i
const WINDOWS_DRIVE_PREFIX_RE = /^\/([A-Za-z]:(?:\/|$))/
const FILE_AUTOLINK_RE = /<((?:file:\/\/|sandbox:(?:\/\/)?\/(?!\/))[^\s<>]+)>/gi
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

function shortenedPathLabel(label: string, target: string): string | undefined {
  const trimmed = trimOuterBackticks(label.trim()).trim()
  if (!trimmed || FILE_SCHEME_RE.test(trimmed)) {
    return fileNameFromTarget(target)
  }
  const normalizedLabel = canonicalizeWindowsDrive(normalizePath(trimmed))
  if (!normalizedLabel.includes('/')) {
    return undefined
  }
  const normalizedTarget = canonicalizeWindowsDrive(normalizePath(target))
  if (normalizedLabel === normalizedTarget) {
    return fileNameFromTarget(target)
  }
  const destination = parseFileLinkLocation(normalizedTarget)
  if (normalizedLabel === destination?.pathText) {
    return fileNameFromTarget(target)
  }
  if (!destination || !/^(?:[a-z]:)?\//.test(normalizedLabel)) {
    return undefined
  }
  const source = parseFileLinkLocation(normalizedLabel)
  if (source?.pathText !== destination.pathText) {
    return undefined
  }
  // Keep the label's location for a fragment or a plain path. Only supplement a
  // line-only destination when the label supplies a column on that same line.
  if (normalizedTarget === destination.pathText) {
    return fileNameFromTarget(trimmed)
  }
  if (
    source.column !== null &&
    source.line === destination.line &&
    /^:\d+$/.test(normalizedTarget.slice(destination.pathText.length))
  ) {
    return `${fileNameFromTarget(target)}:${source.column}`
  }
  return fileNameFromTarget(target)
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

function unwrapOutsideFences(segment: string): string {
  const preserved: string[] = []
  const stash = (value: string): string => {
    const idx = preserved.length
    preserved.push(value)
    return `\uE000KEEP${idx}\uE001`
  }
  const restore = (value: string): string =>
    value.replace(PRESERVED_PLACEHOLDER_RE, (_m, i: string) => preserved[Number(i)] ?? '')

  let text = replaceInlineCodeSpans(segment, (_code, rawSpan) => stash(rawSpan))
  for (let pass = 0; pass < MAX_NESTING_PASSES; pass += 1) {
    const next = replaceInlineLinks(
      text,
      (label, url, rawUrl, isImage) => {
        if (WEB_LINK_PROTOCOL_RE.test(url)) {
          const destination = needsAngleBrackets(rawUrl) ? `<${rawUrl}>` : rawUrl
          const raw = `${isImage ? '!' : ''}[${label}](${destination})`
          return isImage ? stash(restore(raw)) : raw
        }
        const restoredLabel = restore(label)
        return shortenedPathLabel(restoredLabel, url) ?? label
      },
      { includeImages: true, allowEmptyLabel: true, allowSpacedFileDestinations: true }
    )
    if (next === text) {
      break
    }
    text = next
  }
  text = text.replace(FILE_AUTOLINK_RE, (_match, url: string) => fileNameFromTarget(url))
  return restore(text)
}

/** Unwraps non-web Markdown links and `<file://...>` / `<sandbox:/...>` autolinks outside fenced code blocks and code spans. */
export function unwrapLocalLinks(markdown: string): string {
  if (!markdown.includes('](') && !/file:\/\/|sandbox:\//i.test(markdown)) {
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
