import type { Chunk } from 'micromark-util-types'
import * as scan from './markdown-link-destination-scan'
const MAX_DOC_DELIMS = 16_384
const MAX_DOC_WORK = 262_144
const WORK_BASE = 64
const MAX_DEST_SCAN = 262_144
const MAX_UNCLOSED_COMMENTS = 64
const MAX_RUN = scan.MAX_UNBROKEN_RUN
const MAX_CHARS = scan.MAX_CONTAINER_CHARS
const MAX_DELIMS = scan.MAX_CONTAINER_DELIMITERS
const HTTP_URL = /^https?:\/\//i
const CHUNK_ESCAPES: Record<number, string> = { [-5]: '\r', [-4]: '\n', [-3]: '\r\n', [-2]: '\t' }
export type InlineParseBudget = { delims: number; excessWork: number }
type LabelFrame = { isImage: boolean; hasLink: boolean }
/** Decide in O(n) whether one real parser inline container exceeds safe inline parsing bounds. */
export function exceedsInlineParseBounds(text: string, budget: InlineParseBudget): boolean {
  if (budget.delims > MAX_DOC_DELIMS || budget.excessWork > MAX_DOC_WORK) {
    return true
  }
  let effectiveLen = 0
  let delims = 0
  let runStart = -1
  let runDelims = 0
  let runDots = 0
  let runNonAscii = false
  let lastCloseParen = -2
  let lastCommentClose = -2
  let unclosedComments = 0
  let codeSpanCloseAt = -1
  let escaped = false
  const openLabels: LabelFrame[] = []
  const unclosedTicks = new Set<number>()
  const scanBudget = { remaining: MAX_DEST_SCAN }
  const flushRun = (end: number): boolean => {
    const s = runStart
    const bad =
      s >= 0 &&
      end - s > MAX_RUN &&
      !(
        !runNonAscii &&
        runDelims <= MAX_DELIMS &&
        runDots <= MAX_DELIMS &&
        HTTP_URL.test(text.slice(s, s + 8))
      )
    runStart = -1
    runDelims = runDots = 0
    runNonAscii = false
    return bad
  }
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    const inCode = codeSpanCloseAt !== -1
    const wasEscaped = !inCode && escaped
    escaped = !inCode && !wasEscaped && code === 92
    if (code === 96 && !wasEscaped) {
      let runEnd = i + 1
      while (runEnd < text.length && text.charCodeAt(runEnd) === 96) {
        runEnd++
      }
      const ticks = runEnd - i
      if (inCode) {
        codeSpanCloseAt = i === codeSpanCloseAt ? -1 : codeSpanCloseAt
      } else if (!unclosedTicks.has(ticks)) {
        const closeAt = scan.findClosingBacktickRun(text, runEnd, ticks)
        codeSpanCloseAt = closeAt === -1 ? (unclosedTicks.add(ticks), -1) : closeAt
      }
      runStart = runStart < 0 ? i : runStart
      if ((delims += ticks) > MAX_DELIMS || (effectiveLen += ticks) > MAX_CHARS) {
        return true
      }
      runDelims += ticks
      i = runEnd - 1
      continue
    }
    if (!inCode && !wasEscaped && code === 91) {
      let j = i - 1
      let isImage = false
      if (j >= 0 && text.charCodeAt(j) === 33) {
        while (--j >= 0 && text.charCodeAt(j) === 92) {}
        isImage = (i - 2 - j) % 2 === 0
      }
      openLabels.push({ isImage, hasLink: false })
    } else if (!inCode && !wasEscaped && code === 93 && text.charCodeAt(i + 1) === 40) {
      const top = openLabels.at(-1)
      if (top && (top.isImage || !top.hasLink)) {
        lastCloseParen = lastCloseParen === -2 ? text.lastIndexOf(')') : lastCloseParen
        const dest = scan.scanCompleteLinkDestination(text, i + 1, lastCloseParen, scanBudget)
        if (dest.status !== 'none') {
          if (dest.status === 'exhausted') {
            return true
          }
          openLabels.pop()
          if (!top.isImage) {
            for (const frame of openLabels) {
              frame.hasLink ||= !frame.isImage
            }
          }
          if (dest.safeExempt) {
            const p = runStart >= 0 && text.charCodeAt(runStart) === 33 ? runStart + 1 : runStart
            const plain =
              p >= 0 &&
              text.charCodeAt(p) === 91 &&
              runDelims <= 1 &&
              !text.slice(p + 1, i).includes('.')
            if (
              (delims += 1 + dest.delims) > MAX_DELIMS ||
              flushRun(plain ? -1 : i) ||
              (effectiveLen += 2) > MAX_CHARS
            ) {
              return true
            }
            i = dest.end - 1
            continue
          }
        }
      }
    }
    if (scan.isMarkdownWhitespace(code)) {
      if (flushRun(i) || ++effectiveLen > MAX_CHARS) {
        return true
      }
      continue
    }
    if (code === 60 && !inCode && !wasEscaped) {
      if (text.startsWith('<!--', i)) {
        lastCommentClose = lastCommentClose === -2 ? text.lastIndexOf('-->') : lastCommentClose
        if (i > lastCommentClose && ++unclosedComments > MAX_UNCLOSED_COMMENTS) {
          return true
        }
      } else {
        const tag = scan.scanInlineHtmlTag(text, i, scanBudget)
        if (tag.status !== 'none') {
          if (
            tag.status === 'exhausted' ||
            flushRun(i) ||
            ++delims > MAX_DELIMS ||
            (effectiveLen += 2) > MAX_CHARS
          ) {
            return true
          }
          i = tag.end - 1
          continue
        }
      }
    }
    runStart = runStart < 0 ? i : runStart
    runNonAscii ||= code < 0x21 || code > 0x7e
    runDots += code === 46 ? 1 : 0
    const d = scan.isInlineDelimiter(code) ? 1 : 0
    runDelims += d
    if ((delims += d) > MAX_DELIMS || ++effectiveLen > MAX_CHARS) {
      return true
    }
  }
  if (flushRun(text.length)) {
    return true
  }
  const excess = Math.max(0, delims - WORK_BASE)
  if (
    (budget.delims += delims) > MAX_DOC_DELIMS ||
    (budget.excessWork += excess * excess) > MAX_DOC_WORK
  ) {
    budget.delims = MAX_DOC_DELIMS + 1
    budget.excessWork = MAX_DOC_WORK + 1
    return true
  }
  return false
}
// Mirrors micromark's serializeChunks(chunks, false) so literal fallback is lossless.
export function serializeMicromarkChunks(writes: readonly { chunks: Chunk[] }[]): string {
  const parts: string[] = []
  let atTab = false
  for (const { chunks } of writes) {
    for (const c of chunks) {
      if (c === null || (c === -1 && atTab)) {
        continue
      }
      parts.push(
        typeof c === 'string' ? c : c === -1 ? ' ' : (CHUNK_ESCAPES[c] ?? String.fromCharCode(c))
      )
      atTab = c === -2
    }
  }
  return parts.join('')
}
