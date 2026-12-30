import { ownRetainedString } from '../text/own-retained-string'
import { clampUtf8TextPrefix } from '../text/utf8-byte-limits'
import { withoutTerminalEscapePrefix } from './terminal-escape-prefix'

export const NDJSON_MAX_LINE_BYTES = 16 * 1024 * 1024

const REJECTED_LINE_PREFIX_MAX_BYTES = 64 * 1024
// Bound paused complete records separately from the unterminated suffix: individually valid records can still accumulate.
const PAUSED_COMPLETE_RECORD_QUEUE_MAX_BYTES = 64 * 1024 * 1024

export class NdjsonLineTooLongError extends Error {
  constructor(
    readonly lineBytes: number,
    readonly maxLineBytes: number
  ) {
    super(`NDJSON line exceeds max ${maxLineBytes} bytes (${lineBytes} bytes encoded)`)
    this.name = 'NdjsonLineTooLongError'
  }
}

export type NdjsonRejectedRecord =
  | {
      kind: 'line-too-long'
      maxLineBytes: number
      observedBytes: number
      prefix: string
      droppedCompleteRecords?: true
    }
  | { kind: 'invalid-json'; line: string; error: Error }

export type IncrementalNdjsonFramer = {
  feed(chunk: string): void
  resume(): void
  reset(): void
  /** Once input has ended: the unterminated last line, never parsed as a record. */
  takeTail(): string
}

export type IncrementalNdjsonFramerOptions = {
  maxLineBytes?: number
  shouldPause?: () => boolean
  /** Read before each new line, unparsed; true pauses ahead of it, as `shouldPause` does after. */
  beforeLine?: (input: string, lineStart: number) => boolean
  /** Skips parsing lines the consumer can rule out from their text. */
  acceptLine?: (line: string) => boolean
}

// Why: a strict slice is a V8 SlicedString that pins all of `source`; the whole string needs no copy.
function detachFrom(part: string, source: string): string {
  return part.length === source.length ? part : ownRetainedString(part)
}

/** Matches `/^\s*$/` across all Unicode whitespace without regex overhead on JSON lines. */
function isBlankLine(line: string): boolean {
  const len = line.length
  if (len === 0) {
    return true
  }
  const first = line.charCodeAt(0)
  if (first > 0x20 && first < 0x7f) {
    return false
  }
  for (let i = 0; i < len; i++) {
    const ch = line.charCodeAt(i)
    if (ch > 0x20 && ch < 0x7f) {
      return false
    }
    if (
      ch !== 0x20 &&
      (ch < 0x09 || ch > 0x0d) &&
      ch !== 0xa0 &&
      ch !== 0xfeff &&
      ch !== 0x1680 &&
      (ch < 0x2000 || ch > 0x200a) &&
      ch !== 0x2028 &&
      ch !== 0x2029 &&
      ch !== 0x202f &&
      ch !== 0x205f &&
      ch !== 0x3000
    ) {
      return false
    }
  }
  return true
}

/** Parses and dispatches one complete NDJSON line; returns false on invalid JSON so callers skip pause checks identically to `continue`. */
function dispatchNdjsonLine(
  line: string,
  options: IncrementalNdjsonFramerOptions,
  onRecord: (record: unknown, line: string) => void,
  onRejected: (rejected: NdjsonRejectedRecord) => void
): boolean {
  if (isBlankLine(line) || !(options.acceptLine?.(line) ?? true)) {
    return true
  }
  const text = withoutTerminalEscapePrefix(line)
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    onRejected({
      kind: 'invalid-json',
      line,
      error: error instanceof Error ? error : new Error(String(error))
    })
    return false
  }
  onRecord(parsed, text)
  return true
}

/** Incremental main-process NDJSON framing with bounded unterminated-line retention. */
export function createIncrementalNdjsonFramer(
  onRecord: (record: unknown, line: string) => void,
  onRejected: (rejected: NdjsonRejectedRecord) => void,
  options: IncrementalNdjsonFramerOptions = {}
): IncrementalNdjsonFramer {
  const maxLineBytes = Math.max(1, options.maxLineBytes ?? NDJSON_MAX_LINE_BYTES)
  // No line can exceed an unbounded limit, so measuring segments and keeping a rejection prefix is dead work.
  const unbounded = maxLineBytes === Number.POSITIVE_INFINITY
  const maxPendingInputBytes = Math.max(REJECTED_LINE_PREFIX_MAX_BYTES, maxLineBytes * 2)
  let lineSegments: string[] = []
  let lineBytes = 0
  let prefixSegments: string[] = []
  let prefixBytes = 0
  let discardingOversizedLine = false
  let discardingPausedSuffix = false
  let pendingInput: string | null = null
  let pausedCompleteInput: string[] = []
  let pausedCompleteInputBytes = 0
  let pausedCompleteInputOverflowed = false
  const maxQueuedCompleteInputBytes = Math.max(
    maxPendingInputBytes,
    PAUSED_COMPLETE_RECORD_QUEUE_MAX_BYTES
  )

  const clearLine = (): void => {
    if (lineSegments.length > 0) {
      lineSegments = []
    }
    lineBytes = 0
    if (prefixSegments.length > 0) {
      prefixSegments = []
    }
    prefixBytes = 0
  }

  const rememberPrefix = (segment: string, segmentBytes: number): void => {
    const remainingBytes = REJECTED_LINE_PREFIX_MAX_BYTES - prefixBytes
    if (remainingBytes <= 0 || segment.length === 0) {
      return
    }
    if (segmentBytes <= remainingBytes) {
      prefixSegments.push(segment)
      prefixBytes += segmentBytes
      return
    }
    // Once a segment is cut, stop: later chunks would splice past the cut text.
    prefixSegments.push(clampUtf8TextPrefix(segment, remainingBytes))
    prefixBytes = REJECTED_LINE_PREFIX_MAX_BYTES
  }

  const queuePausedCompleteInput = (complete: string, source: string): void => {
    if (complete.length === 0 || pausedCompleteInputOverflowed) {
      return
    }
    const completeBytes = Buffer.byteLength(complete, 'utf8')
    if (pausedCompleteInputBytes + completeBytes > maxQueuedCompleteInputBytes) {
      pausedCompleteInputOverflowed = true
      onRejected({
        kind: 'line-too-long',
        maxLineBytes: maxQueuedCompleteInputBytes,
        observedBytes: pausedCompleteInputBytes + completeBytes,
        droppedCompleteRecords: true,
        prefix: ownRetainedString(clampUtf8TextPrefix(complete, REJECTED_LINE_PREFIX_MAX_BYTES))
      })
      return
    }
    pausedCompleteInput.push(detachFrom(complete, source))
    pausedCompleteInputBytes += completeBytes
  }

  const retainPendingSuffix = (suffix: string, source: string): void => {
    if (suffix.length === 0) {
      pendingInput = null
      return
    }
    const suffixBytes = Buffer.byteLength(suffix, 'utf8')
    if (suffixBytes > maxPendingInputBytes) {
      pendingInput = null
      discardingPausedSuffix = true
      onRejected({
        kind: 'line-too-long',
        maxLineBytes: maxPendingInputBytes,
        observedBytes: suffixBytes,
        prefix: ownRetainedString(clampUtf8TextPrefix(suffix, REJECTED_LINE_PREFIX_MAX_BYTES))
      })
      return
    }
    pendingInput = detachFrom(suffix, source)
  }

  const retainPausedInput = (input: string, source = input): void => {
    const newlineIndex = input.lastIndexOf('\n')
    queuePausedCompleteInput(newlineIndex === -1 ? '' : input.slice(0, newlineIndex + 1), source)
    retainPendingSuffix(newlineIndex === -1 ? input : input.slice(newlineIndex + 1), source)
  }

  const finishLine = (segment: string): boolean => {
    let line: string
    if (lineSegments.length === 0) {
      line = segment
    } else {
      lineSegments.push(segment)
      line = lineSegments.join('')
      clearLine()
    }
    return dispatchNdjsonLine(line, options, onRecord, onRejected)
  }

  const process = (input: string): void => {
    const inputLen = input.length
    let cursor = 0
    while (cursor < inputLen) {
      if (
        lineSegments.length === 0 &&
        !discardingOversizedLine &&
        options.beforeLine?.(input, cursor)
      ) {
        retainPausedInput(input.slice(cursor), input)
        return
      }
      const newlineIndex = input.indexOf('\n', cursor)
      const hasNewline = newlineIndex !== -1
      const end = hasNewline ? newlineIndex : inputLen
      const segment = input.slice(cursor, end)
      cursor = hasNewline ? end + 1 : end

      if (discardingOversizedLine) {
        if (hasNewline) {
          discardingOversizedLine = false
          clearLine()
        } else {
          return
        }
      } else if (hasNewline && (unbounded || lineBytes + segment.length * 3 <= maxLineBytes)) {
        // Every UTF-16 code unit encodes to <= 3 UTF-8 bytes, so this line is guaranteed within maxLineBytes.
        if (!finishLine(segment)) {
          continue
        }
      } else {
        const segmentBytes = unbounded ? 0 : Buffer.byteLength(segment, 'utf8')
        const nextLineBytes = lineBytes + segmentBytes
        if (nextLineBytes > maxLineBytes) {
          rememberPrefix(segment, segmentBytes)
          const rejected: NdjsonRejectedRecord = {
            kind: 'line-too-long',
            maxLineBytes,
            observedBytes: nextLineBytes,
            prefix: ownRetainedString(prefixSegments.join(''))
          }
          clearLine()
          discardingOversizedLine = !hasNewline
          onRejected(rejected)
        } else if (!hasNewline) {
          const pending = detachFrom(segment, input)
          if (!unbounded) {
            rememberPrefix(pending, segmentBytes)
          }
          lineSegments.push(pending)
          lineBytes = nextLineBytes
          return
        } else if (!finishLine(segment)) {
          continue
        }
      }

      if (options.shouldPause?.() && cursor < inputLen) {
        retainPausedInput(input.slice(cursor), input)
        return
      }
    }
  }

  const resume = (): void => {
    if (options.shouldPause?.() || (pendingInput === null && pausedCompleteInputBytes === 0)) {
      return
    }
    const input = pendingInput
    pendingInput = null
    if (pausedCompleteInput.length > 0) {
      const queued = pausedCompleteInput
      pausedCompleteInput = []
      pausedCompleteInputBytes = 0
      process(queued.join(''))
    }
    if (input !== null) {
      if (options.shouldPause?.()) {
        // Keep the suffix behind records newly queued by a consumer that pauses again.
        const queuedSuffix = pendingInput
        pendingInput = null
        const suffix = `${queuedSuffix ?? ''}${input}`
        retainPendingSuffix(suffix, suffix)
      } else {
        process(input)
      }
    }
  }

  return {
    feed(chunk): void {
      const hadQueuedRecords = pausedCompleteInputBytes > 0
      if (hadQueuedRecords) {
        resume()
      }
      const endedPausedSuffix = discardingPausedSuffix
      // The dropped tail follows the queued records; only new bytes can finish it.
      if (discardingPausedSuffix) {
        const newlineIndex = chunk.indexOf('\n')
        if (newlineIndex === -1) {
          return
        }
        discardingPausedSuffix = false
        chunk = chunk.slice(newlineIndex + 1)
      }
      if (chunk.length === 0) {
        return
      }

      if (pendingInput !== null) {
        retainPausedInput(pendingInput + chunk)
        return
      }
      if ((hadQueuedRecords || endedPausedSuffix) && options.shouldPause?.()) {
        retainPausedInput(chunk)
        return
      }
      process(chunk)
    },
    resume,
    takeTail(): string {
      const tail =
        discardingOversizedLine || discardingPausedSuffix
          ? ''
          : `${lineSegments.join('')}${pendingInput ?? ''}`
      clearLine()
      pendingInput = null
      return tail
    },
    reset(): void {
      clearLine()
      discardingOversizedLine = false
      discardingPausedSuffix = false
      pendingInput = null
      pausedCompleteInput = []
      pausedCompleteInputBytes = 0
      pausedCompleteInputOverflowed = false
    }
  }
}

export function encodeNdjson(msg: unknown, maxLineBytes = NDJSON_MAX_LINE_BYTES): string {
  const line = JSON.stringify(msg)
  // Fast upper bound: each UTF-16 code unit encodes to at most 3 UTF-8 bytes.
  if (typeof line !== 'string' || line.length * 3 > maxLineBytes) {
    const lineBytes = Buffer.byteLength(line, 'utf8')
    if (lineBytes > maxLineBytes) {
      throw new NdjsonLineTooLongError(lineBytes, maxLineBytes)
    }
  }
  return `${line}\n`
}

export type NdjsonParser = Pick<IncrementalNdjsonFramer, 'feed' | 'reset'>

export type NdjsonParserOptions = Pick<IncrementalNdjsonFramerOptions, 'maxLineBytes'>

export function createNdjsonParser(
  onMessage: (msg: unknown) => void,
  onError?: (err: Error) => void,
  options: NdjsonParserOptions = {}
): NdjsonParser {
  const parser = createIncrementalNdjsonFramer(
    (message) => onMessage(message),
    (rejected) => {
      onError?.(
        rejected.kind === 'invalid-json'
          ? rejected.error
          : new Error(
              `NDJSON line exceeds max ${rejected.maxLineBytes} bytes (${rejected.observedBytes} bytes received)`
            )
      )
    },
    options
  )
  return { feed: parser.feed, reset: parser.reset }
}
