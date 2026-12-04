import type { Chunk } from 'micromark-util-types'
import {
  findClosingBacktickRun,
  isInlineDelimiter,
  isMarkdownWhitespace,
  MAX_CONTAINER_CHARS,
  MAX_CONTAINER_DELIMITERS,
  MAX_UNBROKEN_RUN,
  scanCompleteLinkDestination
} from './markdown-link-destination-scan'

const MAX_DOCUMENT_DELIMITERS = 16_384
const MAX_DOCUMENT_EXCESS_WORK = 16_384
const EXCESS_WORK_BASELINE = 16
const MAX_LINK_DEST_SCAN = 262_144
const MAX_UNCLOSED_HTML_COMMENTS = 64
const HTTP_BARE_URL_PREFIX = /^https?:\/\//i
const CHUNK_ESCAPES: Record<number, string> = { [-5]: '\r', [-4]: '\n', [-3]: '\r\n', [-2]: '\t' }
export type InlineParseBudget = { delims: number; excessWork: number }
type OpenLabelFrame = { isImage: boolean; hasLink: boolean }

/** Decide in O(n) whether one real parser inline container exceeds safe inline parsing bounds. */
export function exceedsInlineParseBounds(text: string, budget: InlineParseBudget): boolean {
  if (budget.delims > MAX_DOCUMENT_DELIMITERS || budget.excessWork > MAX_DOCUMENT_EXCESS_WORK) {
    return true
  }
  let effectiveLen = 0
  let delims = 0
  let runStart = -1
  let runDelims = 0
  let runDots = 0
  let runHasNonAscii = false
  let lastCloseParen = -2
  let lastCommentClose = -2
  let unclosedHtmlComments = 0
  let codeSpanCloseAt = -1
  let escaped = false
  const openLabels: OpenLabelFrame[] = []
  const unclosedBacktickRuns = new Set<number>()
  const destScanBudget = { remaining: MAX_LINK_DEST_SCAN }

  const flushRun = (end: number): boolean => {
    const start = runStart
    const exceeds =
      start >= 0 &&
      end - start > MAX_UNBROKEN_RUN &&
      !(
        !runHasNonAscii &&
        runDelims <= MAX_CONTAINER_DELIMITERS &&
        runDots <= MAX_CONTAINER_DELIMITERS &&
        HTTP_BARE_URL_PREFIX.test(text.slice(start, start + 8))
      )
    runStart = -1
    runDelims = runDots = 0
    runHasNonAscii = false
    return exceeds
  }
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    const inCodeSpan = codeSpanCloseAt !== -1
    const wasEscaped = !inCodeSpan && escaped
    escaped = !inCodeSpan && !wasEscaped && code === 92

    if (code === 96 && !wasEscaped) {
      let runEnd = i + 1
      while (runEnd < text.length && text.charCodeAt(runEnd) === 96) {
        runEnd++
      }
      const ticks = runEnd - i
      if (inCodeSpan) {
        codeSpanCloseAt = i === codeSpanCloseAt ? -1 : codeSpanCloseAt
      } else if (!unclosedBacktickRuns.has(ticks)) {
        const closeAt = findClosingBacktickRun(text, runEnd, ticks)
        codeSpanCloseAt = closeAt === -1 ? (unclosedBacktickRuns.add(ticks), -1) : closeAt
      }
      runStart = runStart < 0 ? i : runStart
      if (
        (delims += ticks) > MAX_CONTAINER_DELIMITERS ||
        (effectiveLen += ticks) > MAX_CONTAINER_CHARS
      ) {
        return true
      }
      runDelims += ticks
      i = runEnd - 1
      continue
    }
    if (!inCodeSpan && !wasEscaped && code === 91) {
      let j = i - 1
      let isImage = false
      if (j >= 0 && text.charCodeAt(j) === 33) {
        while (--j >= 0 && text.charCodeAt(j) === 92) {
          // Count preceding backslashes to distinguish \! from \\!
        }
        isImage = (i - 2 - j) % 2 === 0
      }
      openLabels.push({ isImage, hasLink: false })
    } else if (!inCodeSpan && !wasEscaped && code === 93 && text.charCodeAt(i + 1) === 40) {
      const top = openLabels.at(-1)
      if (top && (top.isImage || !top.hasLink)) {
        lastCloseParen = lastCloseParen === -2 ? text.lastIndexOf(')') : lastCloseParen
        const scan = scanCompleteLinkDestination(text, i + 1, lastCloseParen, destScanBudget)
        if (scan.status === 'exhausted') {
          return true
        }
        if (scan.status === 'matched') {
          openLabels.pop()
          if (!top.isImage) {
            for (const frame of openLabels) {
              frame.hasLink ||= !frame.isImage
            }
          }
          if (scan.safeExempt) {
            const prefix =
              runStart >= 0 && text.charCodeAt(runStart) === 33 ? runStart + 1 : runStart
            const plainLabel =
              prefix >= 0 &&
              text.charCodeAt(prefix) === 91 &&
              runDelims <= 1 &&
              !text.slice(prefix + 1, i).includes('.')
            if (
              (delims += 1 + scan.delims) > MAX_CONTAINER_DELIMITERS ||
              flushRun(plainLabel ? -1 : i) ||
              (effectiveLen += 2) > MAX_CONTAINER_CHARS
            ) {
              return true
            }
            i = scan.end - 1
            continue
          }
        }
      }
    }
    if (isMarkdownWhitespace(code)) {
      if (flushRun(i) || ++effectiveLen > MAX_CONTAINER_CHARS) {
        return true
      }
      continue
    }
    runStart = runStart < 0 ? i : runStart
    runHasNonAscii ||= code < 0x21 || code > 0x7e
    runDots += code === 46 ? 1 : 0
    if (code === 60 && !inCodeSpan && !wasEscaped && text.startsWith('<!--', i)) {
      lastCommentClose = lastCommentClose === -2 ? text.lastIndexOf('-->') : lastCommentClose
      if (i > lastCommentClose && ++unclosedHtmlComments > MAX_UNCLOSED_HTML_COMMENTS) {
        return true
      }
    }
    if (isInlineDelimiter(code)) {
      runDelims++
      delims++
    }
    if (delims > MAX_CONTAINER_DELIMITERS || ++effectiveLen > MAX_CONTAINER_CHARS) {
      return true
    }
  }
  if (flushRun(text.length)) {
    return true
  }
  const excess = Math.max(0, delims - EXCESS_WORK_BASELINE)
  if (
    (budget.delims += delims) > MAX_DOCUMENT_DELIMITERS ||
    (budget.excessWork += excess * excess) > MAX_DOCUMENT_EXCESS_WORK
  ) {
    budget.delims = MAX_DOCUMENT_DELIMITERS + 1
    budget.excessWork = MAX_DOCUMENT_EXCESS_WORK + 1
    return true
  }
  return false
}

// Mirrors micromark's serializeChunks(chunks, false) so literal fallback is lossless.
export function serializeMicromarkChunks(writes: readonly { chunks: Chunk[] }[]): string {
  const parts: string[] = []
  let atTab = false
  for (const { chunks } of writes) {
    for (const chunk of chunks) {
      if (chunk === null || (chunk === -1 && atTab)) {
        continue
      }
      parts.push(
        typeof chunk === 'string'
          ? chunk
          : chunk === -1
            ? ' '
            : (CHUNK_ESCAPES[chunk] ?? String.fromCharCode(chunk))
      )
      atTab = chunk === -2
    }
  }
  return parts.join('')
}
