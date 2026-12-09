import {
  MAX_PARTIAL_ESCAPE_TAIL_LENGTH,
  advanceTerminalEscapeBoundary,
  skipOpenEscapeContinuation
} from './terminal-partial-escape-tail'

/** Drop what a tail cut left of an escape sequence, so its parameters do not replay as text. Scans at most MAX_PARTIAL_ESCAPE_TAIL_LENGTH chars of `beforeCut`. */
export function dropEscapeSplitByTailCut(beforeCut: string, tail: string): string {
  return skipOpenEscapeContinuation(
    advanceTerminalEscapeBoundary('', beforeCut.slice(-MAX_PARTIAL_ESCAPE_TAIL_LENGTH)),
    tail
  )
}
