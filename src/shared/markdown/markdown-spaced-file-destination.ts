const OPEN_PAREN = 40
const CLOSE_PAREN = 41
const COLON = 58
const BACKSLASH = 92
const CLOSE_BRACKET = 93
// `"`, `<`, `>` and a backtick: titles, HTML and code, never a bare path.
const NEVER_IN_PATH = new Set([34, 60, 62, 96])

// No other scheme and no `//host`, `\\host` or `file://host`: a spaced path is on the chat's own disk.
const LOCAL_ROOT =
  /^(?:file:(?:\/\/(?:localhost)?)?\/|sandbox:\/|[A-Za-z]:[\\/]|~\/|\.{1,2}[\\/]|\/[^/]+\/)(?!\/)/i
// `see src/a.ts` is prose: a relative path starts with a folder that has no space.
const RELATIVE_ROOT = /^(?!#|www\.|[a-z][\w+.-]*:)[^\s\\/]+[\\/]/i
// An extension has a letter: `docs/Dockerfile, line 4.2` ends in a number.
const FILE_OR_FOLDER_END = /(?:\.(?=\d*[a-z_])\w{1,16}(?:[:#][\w-]+)*|[\\/])$/i
// A link reads these as URL syntax, so `What now?.md` or `50%20off.md` would open another path.
const URL_SYNTAX = /\?|%[\da-f]{2}/i
// `a.ts, src/b.ts`, `a.ts line 42.5` and `x / y.length` go on past one path.
const PAST_ONE_PATH =
  /[\\/]\s|\s(?:~|\.{1,2})?[\\/]|[^\s\\/]\.[a-z]\w{0,15}(?:[:#][\w-]+)*[,;:]?\s/i
const QUOTED_TITLE = / '[^']*'$/

export const WINDOWS_DRIVE_PREFIX = /^[A-Za-z]:\\/
export const WINDOWS_ROUTE_GROUP = /\\\([^()<>/\\\s]+\)(?=[\\/])/
const UNESCAPED_ROUTE_GROUP = new RegExp(String.raw`(?<!\\)(?:\\\\)*${WINDOWS_ROUTE_GROUP.source}`)

// CommonMark reads the separator before `(auth)` as an escape and ends the link at the group's `)`.
export function isWindowsRouteDestination(path: string): boolean {
  return (
    WINDOWS_DRIVE_PREFIX.test(path) &&
    UNESCAPED_ROUTE_GROUP.test(path) &&
    (!path.includes(' ') || isSpacedFileDestination(path))
  )
}

// Check the prefix once even for a long path with many escaped parentheses.
export function windowsFileTailReader(src: string, start: number, max: number) {
  let route: boolean | undefined
  return (pos: number) =>
    hasWindowsFileTail(src, pos + 1, max) &&
    (route ??= isWindowsRouteDestination(src.slice(start, pos)))
}

// A letter after a folder's `\)` may start prose. Only a file extension or separator extends the path.
export function hasWindowsFileTail(src: string, start: number, max: number): boolean {
  if (src[start] !== '\\' && !/^\.\w/.test(src.slice(start, start + 2))) {
    return false
  }
  let end = start
  while (end < max && src.charCodeAt(end) !== CLOSE_PAREN) {
    end++
  }
  if (end >= max) {
    return false
  }
  const tail = src.slice(start, end)
  // An escaped closing parenthesis after a folder link may belong to the surrounding prose.
  if (tail === '\\' && !/^\.\w/.test(src.slice(end + 1, Math.min(end + 3, max)))) {
    return false
  }
  const title = tail.search(/\s["'(]/)
  if (title >= 0) {
    const rest = tail.slice(title).trim()
    const possibleTitle = rest.startsWith('(')
      ? end + 1 < max && src.charCodeAt(end + 1) === CLOSE_PAREN
      : /^(?:"[^"]*"?|'[^']*'?)$/.test(rest)
    if (!possibleTitle) {
      return false
    }
  }
  const name = (title < 0 ? tail : tail.slice(0, title)).trimEnd()
  return (
    !/[\r\n]|\]\(/.test(tail) &&
    !URL_SYNTAX.test(name) &&
    !/[\s("<>\x60]/.test(name) &&
    FILE_OR_FOLDER_END.test(name)
  )
}

/** Stops at the next `](` so a line of unfinished destinations stays linear. */
export function spacedDestinationReader() {
  let depth = 0
  let previous = 0
  let position = 0
  let hasDrive = false
  let canHaveTitle = false
  return (code: number, checkTitle = false): 'more' | 'title' | 'end' | 'escapedEnd' | 'none' => {
    position += 1
    hasDrive ||= position === 2 && code === COLON && /[a-z]/i.test(String.fromCharCode(previous))

    const title = checkTitle && canHaveTitle && depth === 0 && previous !== 32 && code <= 32
    const afterSlash = previous === BACKSLASH
    const isNextLink = previous === CLOSE_BRACKET && code === OPEN_PAREN
    previous = afterSlash && code === BACKSLASH ? 0 : code
    if (title) {
      return 'title'
    }
    if (code < 32 || code === 127 || NEVER_IN_PATH.has(code) || isNextLink) {
      return 'none'
    }
    if (afterSlash && !hasDrive) {
      return 'more'
    }
    if (code === CLOSE_PAREN && depth === 0) {
      return afterSlash ? 'escapedEnd' : 'end'
    }
    // A Windows route needs a closed group before its title can start.
    canHaveTitle ||= hasDrive && !afterSlash && code === CLOSE_PAREN
    depth += code === OPEN_PAREN ? 1 : code === CLOSE_PAREN ? -1 : 0
    return 'more'
  }
}

/** Whether `[label](destination)`, which Markdown reads as text for its spaces, is clearly one local path. */
export function isSpacedFileDestination(destination: string): boolean {
  return (
    destination.includes(' ') &&
    destination === destination.trim() &&
    !QUOTED_TITLE.test(destination) &&
    !URL_SYNTAX.test(destination) &&
    (LOCAL_ROOT.test(destination) || RELATIVE_ROOT.test(destination)) &&
    FILE_OR_FOLDER_END.test(destination) &&
    !PAST_ONE_PATH.test(destination)
  )
}
