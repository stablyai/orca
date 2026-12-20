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
