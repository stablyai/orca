import type { Chunk } from 'micromark-util-types'
import {
  findClosingBacktickRun,
  isInlineDelimiter,
  isMarkdownWhitespace,
  scanCompleteLinkDestination
} from './markdown-link-destination-scan'

const MAX_UNBROKEN_RUN = 1_024
const MAX_CONTAINER_CHARS = 16_000
const MAX_CONTAINER_DELIMITERS = 256
const MAX_DOCUMENT_DELIMITERS = 16_384
const MAX_DOCUMENT_EXCESS_WORK = 16_384
const EXCESS_WORK_BASELINE = 16
const MAX_LINK_DEST_SCAN = 262_144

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
  let codeSpanCloseAt = -1
  let escaped = false
  const openLabels: OpenLabelFrame[] = []
  const unclosedBacktickRuns = new Set<number>()
  const destScanBudget = { remaining: MAX_LINK_DEST_SCAN }

  const resetRun = (): void => {
    runStart = -1
    runDelims = 0
    runDots = 0
    runHasNonAscii = false
  }

  const flushRun = (end: number): boolean => {
    if (runStart < 0) {
      return false
    }
    const exceeds =
      end - runStart > MAX_UNBROKEN_RUN &&
      !(
        !runHasNonAscii &&
        runDelims <= MAX_CONTAINER_DELIMITERS &&
        runDots <= MAX_CONTAINER_DELIMITERS &&
        HTTP_BARE_URL_PREFIX.test(text.slice(runStart, runStart + 8))
      )
    resetRun()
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
        if (i === codeSpanCloseAt) {
          codeSpanCloseAt = -1
        }
      } else if (!unclosedBacktickRuns.has(ticks)) {
        const closeAt = findClosingBacktickRun(text, runEnd, ticks)
        if (closeAt === -1) {
          unclosedBacktickRuns.add(ticks)
        } else {
          codeSpanCloseAt = closeAt
        }
      }
      if (runStart < 0) {
        runStart = i
      }
      delims += ticks
      runDelims += ticks
      effectiveLen += ticks
      if (delims > MAX_CONTAINER_DELIMITERS || effectiveLen > MAX_CONTAINER_CHARS) {
        return true
      }
      i = runEnd - 1
      continue
    }

    if (!inCodeSpan && !wasEscaped) {
      if (code === 91) {
        let j = i - 1
        if (j >= 0 && text.charCodeAt(j) === 33) {
          while (--j >= 0 && text.charCodeAt(j) === 92) {
            // Count preceding backslashes to distinguish \! from \\!
          }
          openLabels.push({ isImage: (i - 2 - j) % 2 === 0, hasLink: false })
        } else {
          openLabels.push({ isImage: false, hasLink: false })
        }
      } else if (code === 93 && text.charCodeAt(i + 1) === 40) {
        const top = openLabels.at(-1)
        if (top && (top.isImage || !top.hasLink)) {
          if (lastCloseParen === -2) {
            lastCloseParen = text.lastIndexOf(')')
          }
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
              delims += 1 + scan.delims
              if (delims > MAX_CONTAINER_DELIMITERS) {
                return true
              }
              if (runStart >= 0 && i - runStart > MAX_UNBROKEN_RUN) {
                const prefix = text.charCodeAt(runStart) === 33 ? runStart + 1 : runStart
                const plainLabel =
                  text.charCodeAt(prefix) === 91 &&
                  runDelims <= 1 &&
                  !text.slice(prefix + 1, i).includes('.')
                if (!plainLabel && flushRun(i)) {
                  return true
                }
              }
              resetRun()
              effectiveLen += 2
              if (effectiveLen > MAX_CONTAINER_CHARS) {
                return true
              }
              i = scan.end - 1
              continue
            }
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
    if (runStart < 0) {
      runStart = i
    }
    if (code < 0x21 || code > 0x7e) {
      runHasNonAscii = true
    }
    if (code === 46) {
      runDots++
    }
    if (isInlineDelimiter(code)) {
      runDelims++
      if (++delims > MAX_CONTAINER_DELIMITERS) {
        return true
      }
    }
    if (++effectiveLen > MAX_CONTAINER_CHARS) {
      return true
    }
  }

  if (flushRun(text.length)) {
    return true
  }
  const excess = Math.max(0, delims - EXCESS_WORK_BASELINE)
  const nextDelims = budget.delims + delims
  const nextExcessWork = budget.excessWork + excess * excess
  if (nextDelims > MAX_DOCUMENT_DELIMITERS || nextExcessWork > MAX_DOCUMENT_EXCESS_WORK) {
    budget.delims = MAX_DOCUMENT_DELIMITERS + 1
    budget.excessWork = MAX_DOCUMENT_EXCESS_WORK + 1
    return true
  }
  budget.delims = nextDelims
  budget.excessWork = nextExcessWork
  return false
}

// Mirrors micromark's serializeChunks(chunks, false) so literal fallback is lossless.
export function serializeMicromarkChunks(writes: readonly { chunks: Chunk[] }[]): string {
  const parts: string[] = []
  let atTab = false
  for (const { chunks } of writes) {
    for (const chunk of chunks) {
      if (chunk === null) {
        continue
      }
      if (typeof chunk === 'string') {
        parts.push(chunk)
        atTab = false
        continue
      }
      if (chunk === -1 && atTab) {
        continue
      }
      parts.push(chunk === -1 ? ' ' : (CHUNK_ESCAPES[chunk] ?? String.fromCharCode(chunk)))
      atTab = chunk === -2
    }
  }
  return parts.join('')
}
