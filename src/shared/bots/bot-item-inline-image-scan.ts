// Scans Markdown for image destinations outside fenced code blocks, indented code blocks, and inline code spans.
import {
  createMarkdownCodeSpanScanner,
  skipMarkdownBacktickRun
} from '../markdown/markdown-code-span-scanner'
import {
  createMarkdownFenceRangeCursor,
  findMarkdownLineEnd,
  forEachMarkdownLine,
  getMarkdownFenceRanges,
  skipMarkdownLineBreak
} from '../markdown/markdown-fence-scanner'
import { createMarkdownIndentedCodeCursor } from '../markdown/markdown-indented-code-cursor'

const ASCII_PUNCTUATION_ESCAPE = /\\([!"#$%&'()*+,-./:;<=>?@[\\\]^_`{|}~])/g
const REF_DEFINITION_LINE =
  /^ {0,3}\[([^\]]+)\]:[ \t]*(<[^<>\r\n]+>|[^\s]+)(?:[ \t]+(?:"(?:\\[^]|[^"\r\n])*"|'(?:\\[^]|[^'\r\n])*'|\((?:\\[^]|[^()\r\n])*\)))?[ \t]*$/

function unescapeMarkdownDestination(raw: string): string {
  return raw.replace(ASCII_PUNCTUATION_ESCAPE, '$1')
}

function normalizeRefLabel(label: string): string {
  return label.trim().replace(/\s+/g, ' ').toLowerCase()
}

function skipHorizontalSpaces(text: string, index: number): number {
  let cursor = index
  while (cursor < text.length && (text[cursor] === ' ' || text[cursor] === '\t')) {
    cursor += 1
  }
  return cursor
}

function skipDestinationSpace(text: string, index: number): number {
  const cursor = skipHorizontalSpaces(text, index)
  if (text[cursor] === '\r' && text[cursor + 1] === '\n') {
    return skipHorizontalSpaces(text, cursor + 2)
  }
  if (text[cursor] === '\n' || text[cursor] === '\r') {
    return skipHorizontalSpaces(text, cursor + 1)
  }
  return cursor
}

function nextNonBlankLineStart(text: string, breakIndex: number): number | null {
  const next = skipMarkdownLineBreak(text, breakIndex)
  const nextEnd = findMarkdownLineEnd(text, next)
  return /^[ \t]*$/.test(text.slice(next, nextEnd)) ? null : next
}

function collectReferenceDefinitions(
  markdown: string,
  inFence: (index: number) => boolean,
  inIndentedCode: (index: number) => boolean
): Map<string, string> {
  const definitions = new Map<string, string>()
  forEachMarkdownLine(markdown, (lineStart, lineEnd) => {
    if (inFence(lineStart) || inIndentedCode(lineStart)) {
      return
    }
    const match = REF_DEFINITION_LINE.exec(markdown.slice(lineStart, lineEnd))
    if (!match) {
      return
    }
    const key = normalizeRefLabel(match[1]!)
    if (!key || definitions.has(key)) {
      return
    }
    const rawDest = match[2]!
    const inner = rawDest.startsWith('<') && rawDest.endsWith('>') ? rawDest.slice(1, -1) : rawDest
    definitions.set(key, unescapeMarkdownDestination(inner))
  })
  return definitions
}

function parseOptionalTitle(text: string, start: number): number | null {
  const opener = text[start]
  const closer = opener === '"' ? '"' : opener === "'" ? "'" : opener === '(' ? ')' : null
  if (!closer) {
    return null
  }
  for (let cursor = start + 1; cursor < text.length; cursor += 1) {
    const ch = text[cursor]
    if (ch === '\\') {
      cursor += 1
      continue
    }
    if (ch === closer) {
      return cursor + 1
    }
    if (ch === '\n' || ch === '\r') {
      const next = nextNonBlankLineStart(text, cursor)
      if (next === null) {
        return null
      }
      cursor = next - 1
      continue
    }
    if (opener === '(' && ch === '(') {
      return null
    }
  }
  return null
}

function parseDestinationToken(
  markdown: string,
  start: number
): { rawDest: string; end: number } | null {
  if (markdown[start] === '<') {
    for (let cursor = start + 1; cursor < markdown.length; cursor += 1) {
      const ch = markdown[cursor]
      if (ch === '\\') {
        cursor += 1
        continue
      }
      if (ch === '>') {
        return { rawDest: markdown.slice(start + 1, cursor), end: cursor + 1 }
      }
      if (ch === '<' || ch === '\n' || ch === '\r') {
        return null
      }
    }
    return null
  }
  let cursor = start
  let parenDepth = 0
  while (cursor < markdown.length) {
    const ch = markdown[cursor]
    if (ch === '\\') {
      cursor += 2
      continue
    }
    if (ch === '(') {
      parenDepth += 1
    } else if (ch === ')') {
      if (parenDepth === 0) {
        break
      }
      parenDepth -= 1
    } else if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      break
    }
    cursor += 1
  }
  return parenDepth === 0 ? { rawDest: markdown.slice(start, cursor), end: cursor } : null
}

function parseInlineImageTail(
  markdown: string,
  openParen: number
): { destination: string; end: number } | null {
  const destStart = skipDestinationSpace(markdown, openParen + 1)
  if (destStart >= markdown.length) {
    return null
  }
  const token = parseDestinationToken(markdown, destStart)
  if (!token) {
    return null
  }
  let cursor = skipDestinationSpace(markdown, token.end)
  if (markdown[cursor] === ')') {
    return { destination: unescapeMarkdownDestination(token.rawDest), end: cursor + 1 }
  }
  if (cursor === token.end) {
    return null
  }
  const afterTitle = parseOptionalTitle(markdown, cursor)
  if (afterTitle === null) {
    return null
  }
  cursor = skipDestinationSpace(markdown, afterTitle)
  if (markdown[cursor] !== ')') {
    return null
  }
  return { destination: unescapeMarkdownDestination(token.rawDest), end: cursor + 1 }
}

function findClosingBracket(
  markdown: string,
  openBracket: number,
  allowNesting: boolean,
  codeSpans: ReturnType<typeof createMarkdownCodeSpanScanner>,
  inFence: (index: number) => boolean
): number {
  let depth = 0
  let cursor = openBracket + 1
  while (cursor < markdown.length) {
    if (allowNesting && inFence(cursor)) {
      return -1
    }
    const ch = markdown[cursor]
    if (ch === '\\') {
      cursor += 2
      continue
    }
    if (allowNesting && ch === '`') {
      cursor = codeSpans.findSpanEnd(cursor) ?? skipMarkdownBacktickRun(markdown, cursor)
      continue
    }
    if (ch === '[') {
      if (!allowNesting) {
        return -1
      }
      depth += 1
      cursor += 1
      continue
    }
    if (ch === ']') {
      if (depth === 0) {
        return cursor
      }
      depth -= 1
      cursor += 1
      continue
    }
    if (ch === '\n' || ch === '\r') {
      const next = nextNonBlankLineStart(markdown, cursor)
      if (next === null) {
        return -1
      }
      cursor = next
      continue
    }
    cursor += 1
  }
  return -1
}

/** Visits every Markdown image destination outside code blocks and inline code spans in source order. */
export function forEachMarkdownImageDestination(
  markdown: string,
  visit: (destination: string) => void
): void {
  const fences = getMarkdownFenceRanges(markdown)
  const definitions = collectReferenceDefinitions(
    markdown,
    createMarkdownFenceRangeCursor(fences),
    createMarkdownIndentedCodeCursor(markdown, fences)
  )
  const inFence = createMarkdownFenceRangeCursor(fences)
  const inIndentedCode = createMarkdownIndentedCodeCursor(markdown, fences)
  const codeSpans = createMarkdownCodeSpanScanner(markdown)

  let cursor = 0
  while (cursor < markdown.length) {
    if (inFence(cursor) || inIndentedCode(cursor)) {
      const lineEnd = findMarkdownLineEnd(markdown, cursor)
      cursor =
        lineEnd < markdown.length ? skipMarkdownLineBreak(markdown, lineEnd) : markdown.length
      continue
    }
    const ch = markdown[cursor]
    if (ch === '\\') {
      cursor += 2
      continue
    }
    if (ch === '`') {
      cursor = codeSpans.findSpanEnd(cursor) ?? skipMarkdownBacktickRun(markdown, cursor)
      continue
    }
    if (ch === '!' && markdown[cursor + 1] === '[') {
      const labelClose = findClosingBracket(markdown, cursor + 1, true, codeSpans, inFence)
      if (labelClose !== -1) {
        const afterLabel = labelClose + 1
        if (markdown[afterLabel] === '(') {
          const parsed = parseInlineImageTail(markdown, afterLabel)
          if (parsed) {
            visit(parsed.destination)
            cursor = parsed.end
            continue
          }
        } else if (markdown[afterLabel] === '[') {
          const refClose = findClosingBracket(markdown, afterLabel, false, codeSpans, inFence)
          if (refClose !== -1) {
            const rawRef = markdown.slice(afterLabel + 1, refClose)
            const key = normalizeRefLabel(rawRef || markdown.slice(cursor + 2, labelClose))
            const dest = key ? definitions.get(key) : undefined
            if (dest !== undefined) {
              visit(dest)
              cursor = refClose + 1
              continue
            }
          }
        } else {
          const key = normalizeRefLabel(markdown.slice(cursor + 2, labelClose))
          const dest = key ? definitions.get(key) : undefined
          if (dest !== undefined) {
            visit(dest)
            cursor = afterLabel
            continue
          }
        }
      }
      cursor += 2
      continue
    }
    cursor += 1
  }
}
