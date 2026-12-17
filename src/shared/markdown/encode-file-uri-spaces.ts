import { getMarkdownFenceRanges } from './markdown-fence-scanner'
import { replaceInlineCodeSpans } from './markdown-inline-code-spans'

const LINK_OPEN_RE = /\[(?<=(?:^|[^\\])(?:\\\\)*\[)((?:\\[^]|[^[\]\\])+)\]\((?=file:)/gi
const TRAILING_TITLE_RE = /^([\s\S]*?)([ \t]+(?:"[^"\r\n]*"|'[^'\r\n]*'))$/
const PRESERVED_PLACEHOLDER_RE = /\uE000CODE(\d+)\uE001/g

function findLinkDestinationEnd(text: string, destStart: number): number {
  let depth = 1
  for (let i = destStart; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code === 10 || code === 13 || code === 0xe000) {
      return -1
    }
    if (code === 92) {
      i += 1
      continue
    }
    if (code === 40) {
      depth += 1
    } else if (code === 41) {
      depth -= 1
      if (depth === 0) {
        return i
      }
    }
  }
  return -1
}

function encodeSegmentOutsideFences(segment: string): string {
  if (!segment.includes('](') || !/file:/i.test(segment)) {
    return segment
  }
  const preserved: string[] = []
  const stashed = replaceInlineCodeSpans(segment, (_code, rawSpan) => {
    const idx = preserved.length
    preserved.push(rawSpan)
    return `\uE000CODE${idx}\uE001`
  })
  let result = ''
  let last = 0
  LINK_OPEN_RE.lastIndex = 0
  for (const match of stashed.matchAll(LINK_OPEN_RE)) {
    const destStart = match.index + match[0].length
    if (match.index < last) {
      continue
    }
    const close = findLinkDestinationEnd(stashed, destStart)
    if (close === -1 || close === destStart) {
      continue
    }
    const rawDest = stashed.slice(destStart, close)
    const titleMatch = TRAILING_TITLE_RE.exec(rawDest)
    const urlPart = titleMatch ? titleMatch[1] : rawDest
    const titlePart = titleMatch ? titleMatch[2] : ''
    if (!urlPart.includes(' ')) {
      continue
    }
    result += `${stashed.slice(last, destStart)}${urlPart.replaceAll(' ', '%20')}${titlePart})`
    last = close + 1
  }
  const output = last === 0 ? stashed : result + stashed.slice(last)
  return preserved.length === 0
    ? output
    : output.replace(PRESERVED_PLACEHOLDER_RE, (_m, idx: string) => preserved[Number(idx)] ?? '')
}

/** Encodes raw spaces inside `[label](file:...)` destinations outside code fences and inline code spans. */
export function encodeMarkdownFileUriSpaces(text: string): string {
  if (!text.includes('](') || !/file:/i.test(text)) {
    return text
  }
  const fences = getMarkdownFenceRanges(text)
  if (fences.length === 0) {
    return encodeSegmentOutsideFences(text)
  }
  let result = ''
  let cursor = 0
  for (const [start, end] of fences) {
    if (start > cursor) {
      result += encodeSegmentOutsideFences(text.slice(cursor, start))
    }
    result += text.slice(start, end)
    cursor = end
  }
  if (cursor < text.length) {
    result += encodeSegmentOutsideFences(text.slice(cursor))
  }
  return result
}
