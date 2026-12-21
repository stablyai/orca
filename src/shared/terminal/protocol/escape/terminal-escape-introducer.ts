// Share VT500 dispatch between tail tracking and preview normalization so their DCS/SOS/PM/APC classifications agree.

export type TerminalEscapeIntroducer =
  | 'csi' // [
  | 'osc' // ]
  | 'string' // P / X / ^ / _ open DCS / SOS / PM / APC -- ST-terminated
  | 'intermediate' // 0x20-0x2f, more bytes to come before the final
  | 'execute' // C0 executes / DEL is ignored; the ESC is still pending
  | 'final' // completes a two-byte sequence (ESC 7, ESC 8, ESC c, ...)

/** Classifies the code unit after ESC. `NaN` (ESC at end of input) reads as `final`. */
export function classifyTerminalEscapeIntroducer(code: number): TerminalEscapeIntroducer {
  if (code === 0x5b) {
    return 'csi'
  }
  if (code === 0x5d) {
    return 'osc'
  }
  if (code === 0x50 || code === 0x58 || code === 0x5e || code === 0x5f) {
    return 'string'
  }
  if (code >= 0x20 && code <= 0x2f) {
    return 'intermediate'
  }
  if (code < 0x20 || code === 0x7f) {
    return 'execute'
  }
  return 'final'
}

/** The last consumed code unit, or -1 when the input ends before the sequence does. */
export function findTerminalEscapeSequenceEnd(
  value: string,
  escapeIndex: number,
  introducer: TerminalEscapeIntroducer
): number {
  if (introducer === 'csi') {
    for (let index = escapeIndex + 2; index < value.length; index += 1) {
      const code = value.charCodeAt(index)
      if (code >= 0x40 && code <= 0x7e) {
        return index
      }
    }
    return -1
  }
  if (introducer === 'osc' || introducer === 'string') {
    for (let index = escapeIndex + 2; index < value.length; index += 1) {
      const code = value.charCodeAt(index)
      if (code === 0x07 && introducer === 'osc') {
        return index
      }
      if (code === 0x1b && value.charCodeAt(index + 1) === 0x5c) {
        return index + 1
      }
    }
    return -1
  }
  if (introducer === 'intermediate') {
    let index = escapeIndex + 2
    let code = value.charCodeAt(index)
    while (code >= 0x20 && code <= 0x2f) {
      index += 1
      code = value.charCodeAt(index)
    }
    if (index === value.length) {
      return -1
    }
    // Leave an interrupting ESC or control byte for the caller to process.
    return code >= 0x30 && code <= 0x7e ? index : index - 1
  }
  return escapeIndex + 1
}
