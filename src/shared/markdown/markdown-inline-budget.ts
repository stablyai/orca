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
const isCjkBreak = (c: number): boolean =>
  (c >= 0x3000 && c <= 0x9fff) || (c >= 0xf900 && c <= 0xfaff) || (c >= 0xff00 && c <= 0xffef)
export type InlineParseBudget = { delims: number; excessWork: number }
type LabelFrame = { isImage: boolean; hasLink: boolean }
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
  let escaped = false
  let prevEmph = -1
  let emphRun = 0
  const openLabels: LabelFrame[] = []
  const unclosedTicks = new Set<number>()
  const scanBudget = { remaining: MAX_DEST_SCAN }
  const urlAt = (s: number, end: number): boolean => {
    const u = text.charCodeAt(s) === 60 && (end < 0 || text.charCodeAt(end - 1) === 62) ? s + 1 : s
    return HTTP_URL.test(text.slice(u, u + 8))
  }
  const flushRun = (end: number): boolean => {
    const s = runStart
    const bad =
      s >= 0 &&
      end - s > MAX_RUN &&
      !(!runNonAscii && runDelims <= MAX_DELIMS && runDots <= MAX_DELIMS && urlAt(s, end))
    runStart = -1
    runDelims = runDots = 0
    runNonAscii = false
    return bad
  }
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    const wasEscaped = escaped
    escaped = !wasEscaped && code === 92
    if (code === 96 && !wasEscaped) {
      let runEnd = i + 1
      while (text.charCodeAt(runEnd) === 96) {
        runEnd++
      }
      const ticks = runEnd - i
      const closeAt = unclosedTicks.has(ticks)
        ? -1
        : scan.findClosingBacktickRun(text, runEnd, ticks)
      if (closeAt !== -1) {
        if (
          flushRun(i) ||
          ++delims > MAX_DELIMS ||
          (effectiveLen += closeAt + ticks - i) > MAX_CHARS
        ) {
          return true
        }
        i = closeAt + ticks - 1
      } else {
        unclosedTicks.add(ticks)
        runStart = runStart < 0 ? i : runStart
        if ((delims += ticks) > MAX_DELIMS || (effectiveLen += ticks) > MAX_CHARS) {
          return true
        }
        runDelims += ticks
        i = runEnd - 1
      }
      prevEmph = -1
      continue
    }
    if (!wasEscaped && code === 91) {
      let j = i - 1
      if (text.charCodeAt(j) === 33) {
        while (text.charCodeAt(--j) === 92) {}
      }
      openLabels.push({
        isImage: text.charCodeAt(i - 1) === 33 && (i - 2 - j) % 2 === 0,
        hasLink: false
      })
    } else if (!wasEscaped && code === 93 && text.charCodeAt(i + 1) === 40) {
      const top = openLabels.at(-1)
      if (top && (top.isImage || !top.hasLink)) {
        lastCloseParen = lastCloseParen === -2 ? text.lastIndexOf(')') : lastCloseParen
        const dest = scan.scanCompleteLinkDestination(text, i + 1, lastCloseParen, scanBudget)
        if (dest.status === 'exhausted') {
          return true
        }
        if (dest.status === 'matched') {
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
            prevEmph = -1
            continue
          }
        }
      }
    }
    if (
      scan.isMarkdownWhitespace(code) ||
      (isCjkBreak(code) && !(runStart >= 0 && urlAt(runStart, -1)))
    ) {
      if (flushRun(i) || ++effectiveLen > MAX_CHARS) {
        return true
      }
      prevEmph = -1
      continue
    }
    if (code === 60 && !wasEscaped && text.startsWith('<!--', i)) {
      lastCommentClose = lastCommentClose === -2 ? text.lastIndexOf('-->') : lastCommentClose
      if (i > lastCommentClose && ++unclosedComments > MAX_UNCLOSED_COMMENTS) {
        return true
      }
    } else if (code === 60 && !wasEscaped) {
      const tag = scan.scanInlineHtmlTag(text, i, scanBudget)
      if (tag.status === 'exhausted') {
        return true
      }
      if (tag.status === 'matched') {
        if (flushRun(i) || ++delims > MAX_DELIMS || (effectiveLen += tag.cost) > MAX_CHARS) {
          return true
        }
        i = tag.end - 1
        prevEmph = -1
        continue
      }
    }
    runStart = runStart < 0 ? i : runStart
    runNonAscii ||= code < 0x21 || code > 0x7e
    runDots += code === 46 ? 1 : 0
    const isDelim = scan.isInlineDelimiter(code)
    const isEmph = code === 42 || code === 95 || code === 126
    runDelims += isDelim ? 1 : 0
    emphRun = isEmph && !wasEscaped ? (code === prevEmph ? emphRun + 1 : 1) : 0
    prevEmph = emphRun > 0 ? code : -1
    delims += !isDelim ? 0 : emphRun === 2 || emphRun === 3 ? 0 : emphRun === 4 ? 3 : 1
    if (delims > MAX_DELIMS || ++effectiveLen > MAX_CHARS) {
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
