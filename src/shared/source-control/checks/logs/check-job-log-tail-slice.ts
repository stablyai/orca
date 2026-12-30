import {
  clampUtf8TextPrefix,
  clampUtf8TextTail,
  getUtf8ByteLength,
  isUtf8ByteLengthWithinLimit,
  measureUtf8ByteLength
} from '../../../text/utf8-byte-limits'
import {
  stripAnsiEscapeSequences,
  TERMINAL_CONTROL_CHARACTER_PATTERN
} from '../../../terminal/protocol/escape/ansi-escape-sequences'
import { PR_CHECK_LOG_TAIL_BYTES, sanitizeCheckJobLogExcerpt } from './check-job-log-excerpt'

const PR_CHECK_LOG_TAIL_LINES = 200
const PR_CHECK_LOG_TAIL_RECENT_LINES = 100
const PR_CHECK_LOG_TAIL_ERROR_CONTEXT_LINES = 2
const PR_CHECK_LOG_TAIL_MAX_EARLIER_LINES = 30
export const PR_CHECK_LOG_TAIL_EARLIER_SEPARATOR = '… earlier errors …'
const FAILURE_LINES_MAX_BYTES = PR_CHECK_LOG_TAIL_BYTES / 4

// Install/cache output may bury earlier errors; retain a small error window without downloading the full log.
const ERROR_LINE_PATTERN =
  /(?:##\[error\]|::error::|::error\b|\berror:|FAILED|exit code|ENOENT|EACCES|panic:|AssertionError)/i
const CARGO_PASSING_SUMMARY_PATTERN = /(\btest result: ok\.\s+\d+ passed;\s+0\s+)failed(?=;|\s|$)/gi

// Failures that ERROR_LINE_PATTERN misses. FAIL must start the line, after any CI timestamp and task name
// (`web:test: FAIL a.test.ts`), so totals such as `0 FAIL` and passing tests named after it stay out.
const CERTAIN_FAILURE_PATTERN =
  /^(?:\d{4}-\d\d-\d\dT\S+ )?(?:(?:\S+ )?\S+:\s)?[\s=[-]*FAIL(?![\w=-]|:?\s+0\b)|\berror\[\w+\]:|\berror [A-Z]+\d+:/
// Passing tests print these too, so they never replace a tail line.
const FAILURE_LINE_PATTERN =
  /^(?:\d{4}-\d\d-\d\dT\S+ )?(?:(?:\S+ )?\S+:\s)?[\s=[-]*FAIL(?![\w=-]|:?\s+0\b)|\berror\[\w+\]:|\berror [A-Z]+\d+:|\bpanicked at\b|\b[A-Z]\w*(?:Error|Exception):\s/
// Rule out most lines before the slower ANSI strip. `[^ -~]` allows for the escapes it removes.
const CERTAIN_FAILURE_HINT = /FAIL(?![\w=-]|:?\s+0\b)|rror(?:[^ -Z\\-~]| [A-Z]+\d| [A-Z]*[^ -~])/
const FAILURE_LINE_HINT =
  /FAIL(?![\w=-]|:?\s+0\b)|rror(?:[^ -Z\\-~]| [A-Z]+\d| [A-Z]*[^ -~])|(?:rror|xception)(?::[^!-~]|[^ -~])|panicked/

type LineMatcher = RegExp | ((candidate: string) => boolean)

function matchesCandidate(candidate: string, matcher: LineMatcher): boolean {
  const line = stripAnsiEscapeSequences(candidate).replace(TERMINAL_CONTROL_CHARACTER_PATTERN, '')
  return typeof matcher === 'function' ? matcher(line) : matcher.test(line)
}

function lineMatches(rawLine: string, matcher: LineMatcher): boolean {
  if (isUtf8ByteLengthWithinLimit(rawLine, PR_CHECK_LOG_TAIL_BYTES)) {
    return matchesCandidate(rawLine, matcher)
  }
  const windowBytes = PR_CHECK_LOG_TAIL_BYTES / 2
  return (
    matchesCandidate(clampUtf8TextPrefix(rawLine, windowBytes), matcher) ||
    matchesCandidate(clampUtf8TextTail(rawLine, windowBytes).text, matcher)
  )
}

function matchesErrorMarker(candidate: string): boolean {
  // Most lines have no marker, so only a match pays for the replace.
  return (
    ERROR_LINE_PATTERN.test(candidate) &&
    ERROR_LINE_PATTERN.test(candidate.replace(CARGO_PASSING_SUMMARY_PATTERN, '$1'))
  )
}

export function isCheckLogErrorLine(line: string): boolean {
  return lineMatches(line, matchesErrorMarker)
}

function applyLogTailByteCap(text: string): string {
  if (isUtf8ByteLengthWithinLimit(text, PR_CHECK_LOG_TAIL_BYTES)) {
    return text
  }
  return clampUtf8TextTail(text, PR_CHECK_LOG_TAIL_BYTES).text
}

function joinLogExcerptWithByteCap(prefixLines: string[], recentLines: string[]): string {
  const prefix = prefixLines.join('\n')
  // Oversized prefixes need no exact byte count, including multibyte text.
  const prefixByteLength =
    prefix.length >= PR_CHECK_LOG_TAIL_BYTES ||
    !isUtf8ByteLengthWithinLimit(prefix, PR_CHECK_LOG_TAIL_BYTES)
      ? PR_CHECK_LOG_TAIL_BYTES
      : getUtf8ByteLength(prefix)
  if (prefixByteLength >= PR_CHECK_LOG_TAIL_BYTES) {
    return clampUtf8TextTail(prefix, PR_CHECK_LOG_TAIL_BYTES).text
  }

  const separator = prefix.length > 0 && recentLines.length > 0 ? '\n' : ''
  const recentBudget = PR_CHECK_LOG_TAIL_BYTES - prefixByteLength - getUtf8ByteLength(separator)
  const recentTail = clampUtf8TextTail(recentLines.join('\n'), recentBudget).text
  return `${prefix}${separator}${recentTail}`
}

function collectEarlierErrorLineIndexes(lines: string[], recentStart: number): number[] {
  const indexes = new Set<number>()
  // Newest-first errors and descending windows add the newest unique indexes first.
  for (let index = recentStart - 1; index >= 0; index -= 1) {
    if (!isCheckLogErrorLine(lines[index] ?? '')) {
      continue
    }
    const contextStart = Math.max(0, index - PR_CHECK_LOG_TAIL_ERROR_CONTEXT_LINES)
    const contextEnd = Math.min(recentStart - 1, index + PR_CHECK_LOG_TAIL_ERROR_CONTEXT_LINES)
    for (let contextIndex = contextEnd; contextIndex >= contextStart; contextIndex -= 1) {
      indexes.add(contextIndex)
      if (indexes.size === PR_CHECK_LOG_TAIL_MAX_EARLIER_LINES) {
        return [...indexes].sort((left, right) => left - right)
      }
    }
  }
  return [...indexes].sort((left, right) => left - right)
}

function isMarkerLine(line: string): boolean {
  return isCheckLogErrorLine(line) || lineMatches(line, FAILURE_LINE_PATTERN)
}

/** Newest failures first, each with its context, before the part of the tail that fits. They use spare bytes
 *  and tail lines that precede its first error or failure, so they never push out a newer one. */
function collectEarlierFailureLineIndexes(
  lines: string[],
  tailStart: number,
  usedBytes: number
): number[] {
  const lineBytes = (index: number) =>
    measureUtf8ByteLength(lines[index] ?? '', { stopAfterBytes: PR_CHECK_LOG_TAIL_BYTES })
      .byteLength + 1
  let budget = PR_CHECK_LOG_TAIL_BYTES - usedBytes
  let shownStart = lines.length
  while (shownStart > tailStart && lineBytes(shownStart - 1) <= budget) {
    shownStart -= 1
    budget -= lineBytes(shownStart)
  }
  // The byte cap can cut this line, so any added line would push out the part still shown.
  if (shownStart > tailStart && isMarkerLine(lines[shownStart - 1] ?? '')) {
    return []
  }
  const spareBytes = shownStart > tailStart ? 0 : budget
  for (
    let index = shownStart;
    index < lines.length &&
    budget < FAILURE_LINES_MAX_BYTES &&
    !lines.slice(index, index + PR_CHECK_LOG_TAIL_ERROR_CONTEXT_LINES + 1).some(isMarkerLine);
    index += 1
  ) {
    budget += lineBytes(index)
  }
  budget = Math.min(budget, FAILURE_LINES_MAX_BYTES)
  const freedBytes = Math.max(0, budget - spareBytes)

  const indexes = new Set<number>()
  for (
    let index = shownStart - 1;
    index >= 0 && indexes.size < PR_CHECK_LOG_TAIL_MAX_EARLIER_LINES;
    index -= 1
  ) {
    const line = lines[index] ?? ''
    // A line has at least one byte per code unit, so this skips lines that cannot fit without measuring them.
    const fitsSpareBytes = line.length < budget - freedBytes
    const hint = fitsSpareBytes ? FAILURE_LINE_HINT : CERTAIN_FAILURE_HINT
    const pattern = fitsSpareBytes ? FAILURE_LINE_PATTERN : CERTAIN_FAILURE_PATTERN
    if (line.length >= budget || !hint.test(line) || !lineMatches(line, pattern)) {
      continue
    }
    const isCertain = !fitsSpareBytes || lineMatches(line, CERTAIN_FAILURE_PATTERN)
    const reservedBytes = isCertain ? 0 : freedBytes
    if (lineBytes(index) > budget - reservedBytes) {
      continue
    }
    for (const candidate of [index, index + 1, index - 1, index + 2, index - 2]) {
      const isNew = candidate >= 0 && candidate < shownStart && !indexes.has(candidate)
      const hasRoom = indexes.size < PR_CHECK_LOG_TAIL_MAX_EARLIER_LINES
      if (isNew && hasRoom && lineBytes(candidate) <= budget - reservedBytes) {
        indexes.add(candidate)
        budget -= lineBytes(candidate)
      }
    }
  }
  return [...indexes]
}

function buildCheckLogTail(logText: string): string {
  const lines = logText.split(/\r\n|\r|\n/)
  const recentStart = Math.max(0, lines.length - PR_CHECK_LOG_TAIL_RECENT_LINES)

  if (recentStart === 0) {
    return applyLogTailByteCap(lines.join('\n'))
  }

  const errorIndexes = collectEarlierErrorLineIndexes(lines, recentStart)
  const tailStart =
    errorIndexes.length > 0 ? recentStart : Math.max(0, lines.length - PR_CHECK_LOG_TAIL_LINES)
  const toPrefix = (indexes: number[]) => [
    ...indexes.map((index) => lines[index] ?? ''),
    PR_CHECK_LOG_TAIL_EARLIER_SEPARATOR
  ]
  const usedBytes = measureUtf8ByteLength(toPrefix(errorIndexes).join('\n'), {
    stopAfterBytes: PR_CHECK_LOG_TAIL_BYTES
  }).byteLength
  const failureIndexes = collectEarlierFailureLineIndexes(lines, tailStart, usedBytes)
  const earlierIndexes = [...new Set([...errorIndexes, ...failureIndexes])]
  if (earlierIndexes.length === 0) {
    return applyLogTailByteCap(lines.slice(tailStart).join('\n'))
  }
  // Retain earlier error context even when the recent tail alone exceeds the byte cap.
  return joinLogExcerptWithByteCap(
    toPrefix(earlierIndexes.sort((left, right) => left - right)),
    lines.slice(tailStart)
  )
}

export function sliceCheckLogTail(logText: string): string {
  // Cached excerpts must not pin the downloaded log behind a small V8 slice.
  return sanitizeCheckJobLogExcerpt(buildCheckLogTail(logText))
}
