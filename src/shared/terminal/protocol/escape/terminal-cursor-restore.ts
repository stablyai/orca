export const CURSOR_SHOW_SEQUENCE = '\x1b[?25h'

export const CURSOR_HIDE_SEQUENCE = '\x1b[?25l'

function containsCursorPositionSequence(data: string): boolean {
  let offset = data.indexOf('\x1b[')
  while (offset !== -1) {
    let index = offset + 2
    while (index < data.length) {
      const char = data[index]
      if (char === 'G' || char === 'H' || char === 'f') {
        return true
      }
      if ((char < '0' || char > '9') && char !== ';') {
        break
      }
      index += 1
    }
    offset = data.indexOf('\x1b[', offset + 2)
  }
  return false
}

const CURSOR_VISIBILITY_PREFIX = CURSOR_SHOW_SEQUENCE.slice(0, -1)

// One pass finds either ?25h or ?25l, since both share the prefix.
function scanCursorVisibilityToggle(data: string): boolean {
  let index = data.indexOf(CURSOR_VISIBILITY_PREFIX)
  while (index !== -1) {
    const final = data[index + CURSOR_VISIBILITY_PREFIX.length]
    if (final === 'h' || final === 'l') {
      return true
    }
    index = data.indexOf(CURSOR_VISIBILITY_PREFIX, index + CURSOR_VISIBILITY_PREFIX.length)
  }
  return false
}

/** `carriedTail` is the previous chunk's trailing bytes, so a toggle split across the boundary still counts. */
export function containsCursorVisibilityToggle(data: string, carriedTail = ''): boolean {
  return (
    scanCursorVisibilityToggle(data) ||
    (carriedTail !== '' &&
      scanCursorVisibilityToggle(`${carriedTail}${data.slice(0, CURSOR_VISIBILITY_PREFIX.length)}`))
  )
}

export function containsCursorRestore(data: string): boolean {
  const hideIndex = data.indexOf(CURSOR_HIDE_SEQUENCE)
  const showIndex = data.lastIndexOf(CURSOR_SHOW_SEQUENCE)
  return hideIndex !== -1 && showIndex > hideIndex && containsCursorPositionSequence(data)
}
