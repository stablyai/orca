// Remove only the spaces shared by every nonblank selection row so copied agent gutters disappear without losing relative code/list indentation.
// Column-0 or mid-line selections share no gutter and stay untouched.

// Selections contain expanded tabs and xterm-normalized NBSP, so only plain spaces need matching.
function measureGutter(selection: string): number {
  let gutter = Infinity
  let start = 0
  while (start < selection.length) {
    const newline = selection.indexOf('\n', start)
    const end = newline === -1 ? selection.length : newline
    // Keep a trailing CR with its row so blank CRLF lines do not cancel the gutter.
    const stop = end > start && selection.charCodeAt(end - 1) === 13 ? end - 1 : end
    let pos = start
    const limit = Math.min(stop, start + gutter)
    while (pos < limit && selection.charCodeAt(pos) === 32) {
      pos++
    }
    if (pos < stop) {
      gutter = Math.min(gutter, pos - start)
      if (!gutter) {
        return 0
      }
    }
    start = end + 1
  }
  return Number.isFinite(gutter) ? gutter : 0
}

export function stripTerminalSelectionGutter(selection: string): string {
  if (!selection || !/^[ \r\n]/.test(selection)) {
    return selection
  }
  if (!selection.includes('\n')) {
    const first = selection.search(/[^ ]/)
    return first < 0 || (first === selection.length - 1 && selection.endsWith('\r'))
      ? selection
      : selection.slice(first)
  }
  if (!/[^ \r\n]|\r(?!\n|$)/.test(selection)) {
    return selection
  }
  const gutter = measureGutter(selection)
  if (gutter === 0) {
    return selection
  }
  // Keep line terminators and all content between removed prefixes in the original string.
  const parts: string[] = []
  let from = 0
  let start = 0
  while (start < selection.length) {
    let pos = start
    while (pos - start < gutter && selection.charCodeAt(pos) === 32) {
      pos++
    }
    if (pos > start) {
      parts.push(selection.slice(from, start))
      from = pos
    }
    const end = selection.indexOf('\n', pos)
    if (end === -1) {
      break
    }
    start = end + 1
  }
  parts.push(selection.slice(from))
  return parts.join('')
}
