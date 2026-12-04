import type { Chunk } from 'micromark-util-types'

const MAX_UNBROKEN_RUN = 1_024
const MAX_CONTAINER_CHARS = 16_000
const MAX_CONTAINER_DELIMITERS = 256
const MAX_DOCUMENT_DELIMITERS = 16_384
const MAX_DOCUMENT_EXCESS_WORK = 16_384
const EXCESS_WORK_BASELINE = 16
const MAX_LINK_DEST_PARENS = 32
const MAX_LINK_DEST_SCAN = 262_144

export type InlineParseBudget = { delims: number; excessWork: number }

const isInlineDelimiter = (code: number): boolean =>
  code === 42 || // *
  code === 95 || // _
  code === 126 || // ~
  code === 96 || // `
  code === 91 || // [
  code === 93 || // ]
  code === 60 || // <
  code === 36 || // $
  code === 92 || // \
  code === 38 || // &
  code === 64 // @

const isWhitespace = (code: number): boolean =>
  code === 32 || code === 9 || code === 10 || code === 13

// Matches CommonMark's 32-level balanced paren limit and caps total scan work per container.
function scanCompleteLinkDestination(
  text: string,
  openParen: number,
  lastCloseParen: number,
  scanBudget: { remaining: number }
): number {
  if (openParen >= lastCloseParen) {
    return -1
  }
  let depth = 0
  let escaped = false
  for (let i = openParen + 1; i <= lastCloseParen; i++) {
    if (--scanBudget.remaining < 0) {
      return -2
    }
    const code = text.charCodeAt(i)
    if (escaped) {
      escaped = false
      continue
    }
    if (code === 92) {
      escaped = true
      continue
    }
    if (isWhitespace(code)) {
      return -1
    }
    if (code === 40) {
      depth++
      if (depth > MAX_LINK_DEST_PARENS) {
        return -1
      }
      continue
    }
    if (code === 41) {
      if (depth === 0) {
        return i + 1
      }
      depth--
    }
  }
  return -1
}

function isBareUrlPrefix(text: string, start: number): boolean {
  const head = text.slice(start, start + 8).toLowerCase()
  return (
    head.startsWith('https://') ||
    head.startsWith('http://') ||
    head.startsWith('mailto:') ||
    head.startsWith('file://')
  )
}

/** Decide in O(n) whether one real parser inline container exceeds safe inline parsing bounds. */
export function exceedsInlineParseBounds(text: string, budget: InlineParseBudget): boolean {
  if (budget.delims > MAX_DOCUMENT_DELIMITERS || budget.excessWork > MAX_DOCUMENT_EXCESS_WORK) {
    return true
  }
  let effectiveLen = 0
  let delims = 0
  let runStart = -1
  let runDelims = 0
  let runHasNonAscii = false
  let lastCloseParen = -2
  const destScanBudget = { remaining: MAX_LINK_DEST_SCAN }

  const flushRun = (end: number): boolean => {
    if (runStart < 0) {
      return false
    }
    const runLen = end - runStart
    const wasRunDelims = runDelims
    const wasNonAscii = runHasNonAscii
    const start = runStart
    runStart = -1
    runDelims = 0
    runHasNonAscii = false
    if (runLen <= MAX_UNBROKEN_RUN) {
      return false
    }
    // Exempt ASCII bare URLs, but not delimiter-flooded or CJK-terminator-flooded URLs.
    return !(
      !wasNonAscii &&
      wasRunDelims <= MAX_CONTAINER_DELIMITERS &&
      isBareUrlPrefix(text, start)
    )
  }

  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code === 93 && text.charCodeAt(i + 1) === 40) {
      if (lastCloseParen === -2) {
        lastCloseParen = text.lastIndexOf(')')
      }
      const destEnd = scanCompleteLinkDestination(text, i + 1, lastCloseParen, destScanBudget)
      if (destEnd === -2) {
        return true
      }
      if (destEnd !== -1) {
        delims++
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
        runStart = -1
        runDelims = 0
        runHasNonAscii = false
        effectiveLen += 2
        if (effectiveLen > MAX_CONTAINER_CHARS) {
          return true
        }
        i = destEnd - 1
        continue
      }
    }
    if (isWhitespace(code)) {
      if (flushRun(i)) {
        return true
      }
      effectiveLen++
      if (effectiveLen > MAX_CONTAINER_CHARS) {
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
    if (isInlineDelimiter(code)) {
      delims++
      runDelims++
      if (delims > MAX_CONTAINER_DELIMITERS) {
        return true
      }
    }
    effectiveLen++
    if (effectiveLen > MAX_CONTAINER_CHARS) {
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
      switch (chunk) {
        case -5:
          parts.push('\r')
          break
        case -4:
          parts.push('\n')
          break
        case -3:
          parts.push('\r\n')
          break
        case -2:
          parts.push('\t')
          break
        case -1:
          if (!atTab) {
            parts.push(' ')
          }
          break
        default:
          parts.push(String.fromCharCode(chunk))
      }
      atTab = chunk === -2
    }
  }
  return parts.join('')
}
