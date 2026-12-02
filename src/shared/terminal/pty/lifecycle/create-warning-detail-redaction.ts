import { redactString } from '../../../observability/redactor'
import { boundCreateWarningText } from '../../../worktree/creation/create-warning-details'
import {
  DAEMON_CWD,
  DAEMON_SHELL_WRAPPER,
  LOCAL_SHELL_WRAPPER,
  WRAPPER_END,
  readSpawnWrapper
} from './terminal-spawn-wrapper'

const STACK_FRAME = /^\s*at\s/
const ERROR_PREFIX = 'Error: '
/** Shown instead of a detail whose host paths cannot be told apart from the text around them. */
export const HIDDEN_HOST_PATHS_DETAIL =
  "The error named this host's files, so its details are hidden."

// Absolute POSIX, drive-letter and UNC path starts.
const ABSOLUTE = /^(?:\/|[A-Za-z]:[\\/]|\\\\)/
const ABSOLUTE_SOURCE = String.raw`(?:\/|[A-Za-z]:[\\/]|\\\\)`
// A quoted path closes at its own quote kind, and only where a boundary follows that quote.
const QUOTED_PATH = new RegExp(
  ['"', "'", '`']
    .map((quote) => `${quote}${ABSOLUTE_SOURCE}[^${quote}\\r\\n]*${quote}(?=$|[\\s.,;:!?)\\]}])`)
    .join('|'),
  'g'
)
// A quote still opening a path after the quoted pass never closed where a path could end.
const UNCLOSED_QUOTED_PATH = new RegExp(`["'\`]${ABSOLUTE_SOURCE}`)
// A bare path starts after whitespace or a delimiter; an apostrophe inside a word and balanced
// parentheses stay in it. Windows paths often hold spaces, so one runs to the next separator.
const BARE_PATH = new RegExp(
  [
    String.raw`(^|[\s(\[{=,:])`,
    String.raw`(?:\/(?:[^\s"'\x60()\[\]{},;]|'(?=\w)|\([^()\s]*\))+`,
    String.raw`|(?:[A-Za-z]:[\\/]|\\\\)(?:[^"'\x60,;()\r\n]|'(?=\w)|\([^()\r\n]*\))*)`
  ].join(''),
  'g'
)
// A bare path stopped by one of these may run on past it: an unclosed delimiter, or a quote.
const OPENS_AFTER_PATH = new Set(['(', '[', '{', '"', "'", '`'])

// Spawn diagnostics (formatLocalPtyEnvironmentDiag) list unquoted fields, ending at the next known key.
const DIAGNOSTIC_START = /\((shell|cwd): /g
const HAS_DIAGNOSTIC_START = /\((?:shell|cwd): /
const DIAGNOSTIC_CWD = ', cwd: '
const DIAGNOSTIC_END = ', arch: '

// working-directory/validation's messages.
const WORKING_DIRECTORY = 'Working directory "'
const WORKING_DIRECTORY_MISSING =
  '" does not exist. It may have been deleted or is on an unmounted volume (cwd: '
const WORKING_DIRECTORY_NOT_DIRECTORY = '" is not a directory.'
const WORKING_DIRECTORY_CANCELED_START = 'Working directory validation for "'
const WORKING_DIRECTORY_CANCELED = '" was canceled.'
// spawn-preflight's formatMissingDaemonPathError.
const MISSING_DAEMON_PATH_START = "Daemon's "
const MISSING_DAEMON_PATH_KEYS = [" - helper='", " - cwd='"]
const MISSING_DAEMON_PATH_END = "' (orca: "

/** Where a run of trailing periods and colons starts, walking back once. */
function trailingPunctuationStart(text: string): number {
  let start = text.length
  while (start > 0 && (text[start - 1] === '.' || text[start - 1] === ':')) {
    start--
  }
  return start
}

/** Diagnostic `(shell: …, cwd: …, arch: …)` fields with absolute values masked; null when ambiguous. */
function withoutDiagnosticPaths(text: string): string | null {
  let out = ''
  let from = 0
  DIAGNOSTIC_START.lastIndex = 0
  for (let field = DIAGNOSTIC_START.exec(text); field; field = DIAGNOSTIC_START.exec(text)) {
    const valueStart = field.index + field[0].length
    const end = text.indexOf(DIAGNOSTIC_END, valueStart)
    // A value holding ", arch: " ends at its own copy and leaves the real key after it.
    const next = end === -1 ? -1 : text.indexOf(DIAGNOSTIC_END, end + 1)
    if (end === -1 || (next !== -1 && !HAS_DIAGNOSTIC_START.test(text.slice(end, next)))) {
      return null
    }
    let fields = `cwd: ${maskedValue(text.slice(valueStart, end))}`
    if (field[1] === 'shell') {
      const cwd = text.lastIndexOf(DIAGNOSTIC_CWD, end)
      if (cwd < valueStart) {
        return null
      }
      fields = `shell: ${maskedValue(text.slice(valueStart, cwd))}, cwd: ${maskedValue(text.slice(cwd + DIAGNOSTIC_CWD.length, end))}`
    }
    out += `${text.slice(from, field.index)}(${fields}`
    from = end
    DIAGNOSTIC_START.lastIndex = end
  }
  return out + text.slice(from)
}

function maskedValue(value: string): string {
  return ABSOLUTE.test(value) ? '…' : value
}

/** Free text with every host path masked; null when one cannot be told apart from the text around it. */
function withoutFreePaths(text: string): string | null {
  const fielded = withoutDiagnosticPaths(text)
  if (fielded === null) {
    return null
  }
  const quoted = fielded.replace(QUOTED_PATH, (match) => `${match[0]}…${match[0]}`)
  if (UNCLOSED_QUOTED_PATH.test(quoted)) {
    return null
  }
  let ambiguous = false
  const bare = quoted.replace(BARE_PATH, (match: string, lead: string, offset: number) => {
    const after = offset + match.length
    const next = quoted[after]
    // A Windows path already runs over spaces, so a comma after it may still be inside it.
    const windows = match[lead.length] !== '/'
    if (
      (next !== undefined && OPENS_AFTER_PATH.has(next)) ||
      (next === ',' && (windows || (after + 1 < quoted.length && quoted[after + 1] !== ' ')))
    ) {
      ambiguous = true
    }
    // A sentence's closing period is not part of its path.
    return `${lead}…${match.slice(trailingPunctuationStart(match))}`
  })
  return ambiguous ? null : bare
}

/** A path field a producer interpolated raw: masked whole, or kept when it is the worktree's own. */
function maskedPath(value: string): string | null {
  if (ABSOLUTE.test(value)) {
    return '…'
  }
  return /["'`]/.test(value) ? null : withoutFreePaths(value)
}

function joined(parts: readonly (string | null)[]): string | null {
  return parts.includes(null) ? null : parts.join('')
}

function workingDirectoryEnvelope(body: string): string | null {
  const missing = body.indexOf(WORKING_DIRECTORY_MISSING, WORKING_DIRECTORY.length)
  if (missing !== -1) {
    const cwd = body.slice(WORKING_DIRECTORY.length, missing)
    const echoed = missing + WORKING_DIRECTORY_MISSING.length
    // The diagnostic repeats the path, which proves where it ends even when it holds quotes or keys.
    if (!body.startsWith(`${cwd}${DIAGNOSTIC_END}`, echoed)) {
      return null
    }
    const path = maskedPath(cwd)
    return joined([
      WORKING_DIRECTORY,
      path,
      WORKING_DIRECTORY_MISSING,
      path,
      withoutFreePaths(body.slice(echoed + cwd.length))
    ])
  }
  return body.endsWith(WORKING_DIRECTORY_NOT_DIRECTORY)
    ? joined([
        WORKING_DIRECTORY,
        maskedPath(body.slice(WORKING_DIRECTORY.length, -WORKING_DIRECTORY_NOT_DIRECTORY.length)),
        WORKING_DIRECTORY_NOT_DIRECTORY
      ])
    : null
}

function localSpawnEnvelope(body: string): string | null {
  const wrapper = readSpawnWrapper(body, 0)
  if (!wrapper) {
    return null
  }
  // The diagnostic repeats the shell, which proves the wrapper closed at the right terminator.
  const fields = `(shell: ${wrapper.shell}${DIAGNOSTIC_CWD}`
  const diagnostic = body.indexOf(fields, wrapper.end)
  // Its cwd runs to the last key: what follows that key is fixed host facts, never a path.
  const arch = body.lastIndexOf(DIAGNOSTIC_END)
  if (diagnostic === -1 || arch < diagnostic + fields.length) {
    return null
  }
  const shell = maskedPath(wrapper.shell)
  return joined([
    LOCAL_SHELL_WRAPPER,
    shell,
    WRAPPER_END,
    withoutFreePaths(body.slice(wrapper.end, diagnostic)),
    '(shell: ',
    shell,
    DIAGNOSTIC_CWD,
    maskedPath(body.slice(diagnostic + fields.length, arch)),
    withoutFreePaths(body.slice(arch))
  ])
}

function daemonSpawnEnvelope(body: string): string | null {
  const wrapper = readSpawnWrapper(body, 0)
  if (!wrapper || wrapper.cwd === undefined) {
    return null
  }
  const rest = body.slice(wrapper.end)
  // A path holding the wrapper's own separators leaves no telling where it ends.
  if (rest.includes(WRAPPER_END) || rest.includes(DAEMON_CWD)) {
    return null
  }
  return joined([
    DAEMON_SHELL_WRAPPER,
    maskedPath(wrapper.shell),
    DAEMON_CWD,
    maskedPath(wrapper.cwd),
    WRAPPER_END,
    withoutFreePaths(rest)
  ])
}

function missingDaemonPathEnvelope(body: string): string | null {
  const found = MISSING_DAEMON_PATH_KEYS.map((key) => ({ key, at: body.indexOf(key) })).filter(
    ({ at }) => at !== -1
  )
  const first = found.sort((a, b) => a.at - b.at)[0]
  if (!first) {
    return withoutFreePaths(body)
  }
  const valueStart = first.at + first.key.length
  // Fixed host facts follow the path's closing quote, so the last one closes it.
  const end = body.lastIndexOf(MISSING_DAEMON_PATH_END)
  if (end < valueStart) {
    return null
  }
  return joined([
    withoutFreePaths(body.slice(0, first.at)),
    first.key,
    maskedPath(body.slice(valueStart, end)),
    withoutFreePaths(body.slice(end))
  ])
}

/**
 * Host paths other than the worktree's say who and where the user is; they become "…". A known
 * producer's message is read by its fixed parts, since it interpolates paths raw.
 */
function withoutHostPaths(text: string): string | null {
  const lead = text.startsWith(ERROR_PREFIX) ? ERROR_PREFIX : ''
  const body = text.slice(lead.length)
  const masked = body.startsWith(WORKING_DIRECTORY)
    ? workingDirectoryEnvelope(body)
    : body.startsWith(WORKING_DIRECTORY_CANCELED_START)
      ? body.endsWith(WORKING_DIRECTORY_CANCELED)
        ? joined([
            WORKING_DIRECTORY_CANCELED_START,
            maskedPath(
              body.slice(
                WORKING_DIRECTORY_CANCELED_START.length,
                -WORKING_DIRECTORY_CANCELED.length
              )
            ),
            WORKING_DIRECTORY_CANCELED
          ])
        : null
      : body.startsWith(LOCAL_SHELL_WRAPPER)
        ? localSpawnEnvelope(body)
        : body.startsWith(DAEMON_SHELL_WRAPPER)
          ? daemonSpawnEnvelope(body)
          : body.startsWith(MISSING_DAEMON_PATH_START)
            ? missingDaemonPathEnvelope(body)
            : withoutFreePaths(body)
  return masked === null ? null : lead + masked
}

function lastPathSegment(path: string): string {
  return path.split(/[\\/]/).findLast((part) => part !== '') ?? ''
}

/**
 * Host English made safe to send and show: no credentials, stack frames, or host paths; the
 * worktree path becomes its folder name. One line of at most three source lines.
 */
export function sanitizeCreateWarningDetail(text: string, worktreePath: string): string {
  const root = worktreePath.replace(/[\\/]+$/, '')
  const base = lastPathSegment(root)
  // Literal split/join: the path may hold regex metacharacters.
  const forms = base === '' ? [] : [...new Set([root, root.replaceAll('\\', '/')])]
  const detail = forms.reduce(
    (current, form) => (form.length >= 2 ? current.split(form).join(base) : current),
    redactString(text)
      .split(/\r?\n/)
      .filter((line) => line.trim() !== '' && !STACK_FRAME.test(line))
      .slice(0, 3)
      .map((line) => line.trim())
      .join(' ')
  )
  const masked = withoutHostPaths(detail)
  return masked === null ? HIDDEN_HOST_PATHS_DETAIL : boundCreateWarningText(masked)
}
