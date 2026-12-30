/** Parses an ASCII decimal digit slice `input[start..end)` like `Number(slice) || 0` without allocating. */
export function parseCsiDecimalSlice(input: string, start: number, end: number): number {
  const len = end - start
  if (len <= 0) {
    return 0
  }
  if (len > 15) {
    return Number(input.slice(start, end)) || 0
  }
  let value = 0
  for (let i = start; i < end; i++) {
    value = value * 10 + (input.charCodeAt(i) - 0x30)
  }
  return value
}

/** Only an unfinished ESC or CSI within the carry limit can affect the next mode scan. */
export function terminalModeScanTail(input: string, limit: number): string {
  // CSI parameters end at 0x3f. A bare ESC [ or 8-bit CSI can also be split.
  const last = input.charCodeAt(input.length - 1)
  if (last === 0x1b || last === 0x9b) {
    return input.slice(-1)
  }
  if (last < 0x20 || (last > 0x3f && last !== 0x5b)) {
    return ''
  }
  const window = input.length > limit ? input.slice(-limit) : input
  const start = Math.max(window.lastIndexOf('\x1b'), window.lastIndexOf('\x9b'))
  return start === -1 ? '' : window.slice(start)
}

export function shouldDetachTerminalTail(
  input: string,
  tail: string,
  normalizedLength = tail.length
): boolean {
  // Budget 100× per tail across three trackers, including their object overhead.
  if (tail.length < 13 || input.length < 300 * (normalizedLength + 80)) {
    return false
  }
  // A normalized C1 prefix adds two units to an already detached 11–12 unit payload.
  return tail.length >= 15 || input.endsWith(tail)
}
