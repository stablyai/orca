const OPEN_PAREN = 40
const CLOSE_PAREN = 41
const BACKSLASH = 92
const CLOSE_BRACKET = 93
// `"`, `<`, `>` and a backtick: titles, HTML and code, never a bare path.
const NEVER_IN_PATH = new Set([34, 60, 62, 96])

// No other scheme and no `//host`, `\\host` or `file://host`: a spaced path is on the chat's own disk.
const LOCAL_ROOT =
  /^(?:file:(?:\/\/(?:localhost)?)?\/|sandbox:\/|[A-Za-z]:[\\/]|~\/|\.{1,2}[\\/]|\/[^/]+\/)(?!\/)/i
const NAMED_FILE = /^(?!#|[\\/]{2}|[a-z][\w+.-]*:).*[\\/][^\\/]*\.\w{1,16}(?:[:#][\w-]+)*$/i
const QUOTED_TITLE = / '[^']*'$/

/**
 * Reads the destination after `](` one character at a time: `more` while it can go on, `end` at its `)`.
 * It stops at the next `](`, so a line of unfinished links is still read once.
 */
export function spacedDestinationReader(): (code: number) => 'more' | 'end' | 'none' {
  let depth = 0
  let previous = 0
  return (code) => {
    const isEscaped = previous === BACKSLASH
    const isNextLink = previous === CLOSE_BRACKET && code === OPEN_PAREN
    previous = isEscaped && code === BACKSLASH ? 0 : code
    if (code < 32 || code === 127 || NEVER_IN_PATH.has(code) || isNextLink) {
      return 'none'
    }
    if (isEscaped) {
      return 'more'
    }
    if (code === CLOSE_PAREN && depth === 0) {
      return 'end'
    }
    depth += code === OPEN_PAREN ? 1 : code === CLOSE_PAREN ? -1 : 0
    return 'more'
  }
}

/** Whether `[label](destination)`, which Markdown reads as text for its spaces, names a local file. */
export function isSpacedFileDestination(destination: string): boolean {
  return (
    destination.includes(' ') &&
    destination === destination.trim() &&
    !QUOTED_TITLE.test(destination) &&
    (LOCAL_ROOT.test(destination) || NAMED_FILE.test(destination))
  )
}
