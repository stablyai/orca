import { redactString } from '../../../observability/redactor'
import { boundCreateWarningText } from '../../../worktree/creation/create-warning-details'
import { TERMINAL_SPAWN_ISSUE_REQUEST } from './terminal-spawn-error-copy'
import {
  DAEMON_CWD,
  DAEMON_SHELL_WRAPPER,
  LOCAL_SHELL_WRAPPER,
  WRAPPER_END,
  readSpawnWrapper
} from './terminal-spawn-wrapper'

const STACK_FRAME = /^\s*at\s/
const ERROR_PREFIX = 'Error: '
/** Shown instead of a detail that may name host paths it cannot be told apart from. */
export const HIDDEN_HOST_PATHS_DETAIL =
  "The error may name this host's files, so its details are hidden."

const ABSOLUTE = /^(?:\/|[A-Za-z]:[\\/]|\\\\)/
// What makes unknown text unsafe to show: a path start (a slash outside a word such as "and/or",
// home, drive, or any backslash), or a quote, backtick or bracket that could delimit one. An
// apostrophe inside a word is not a quote.
const UNSAFE_FREE_TEXT = /(?:^|[^\w./])\/|~[\\/]|[A-Za-z]:[\\/]|\\|["`([{]|(?:^|\W)'|'(?:\W|$)/
// The redactor's own markers, such as [redacted:github-token], delimit no path.
const REDACTED_MARKER = /\[redacted:[\w-]+\]/g

function escapedSource(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// The host facts formatLocalPtyEnvironmentDiag and the daemon append: never a path.
const ARCH = String.raw`arch: [a-z0-9_]+`
const PLATFORM = String.raw`platform: [a-z0-9]+ [\w.+-]+`
const ORCA = String.raw`orca: [\w.+-]+`
const LOCAL_FACTS = `, ${ARCH}, ${PLATFORM}, ${ORCA}\\)`
const DAEMON_FACTS = String.raw` \(${ORCA}, ${ARCH}, ${PLATFORM}\)$`
const WORKING_DIRECTORY_TAIL = new RegExp(`^${LOCAL_FACTS}\\.$`)
const LOCAL_SPAWN_TAIL = new RegExp(
  `^${LOCAL_FACTS}\\. ${escapedSource(TERMINAL_SPAWN_ISSUE_REQUEST)}$`
)
const DAEMON_TAIL = new RegExp(`^${DAEMON_FACTS}`)
const MISSING_DAEMON_PATH_TAIL = new RegExp(`^'${DAEMON_FACTS}`)

// working-directory/validation's messages.
const WORKING_DIRECTORY = 'Working directory "'
const WORKING_DIRECTORY_MISSING =
  '" does not exist. It may have been deleted or is on an unmounted volume (cwd: '
const WORKING_DIRECTORY_NOT_DIRECTORY = '" is not a directory.'
const WORKING_DIRECTORY_CANCELED_START = 'Working directory validation for "'
const WORKING_DIRECTORY_CANCELED = '" was canceled.'
// spawn-preflight's formatMissingDaemonPathError, up to its quoted path.
const MISSING_DAEMON_PATH_START = "Daemon's "
const MISSING_DAEMON_PATH_HEAD =
  /^Daemon's (?:node-pty install|working directory) is gone \(worktree deleted\?\)\. Restart Orca\. node-pty: (?:posix_spawn|daemon_cwd) failed: ENOENT \(errno 2, No such file or directory\) - (?:helper|cwd)='/
const MISSING_DAEMON_PATH_END = "' (orca: "
// The local spawn's diagnostic keys, which no path inside it may repeat.
const SHELL_FIELD = ' (shell: '
const CWD_FIELD = ', cwd: '
const ARCH_FIELD = ', arch: '

function isSafeFreeText(text: string): boolean {
  return !UNSAFE_FREE_TEXT.test(text.replace(REDACTED_MARKER, ' '))
}

/** A path a producer interpolated raw: masked whole, or kept when it is the worktree's own folder. */
function maskedPath(value: string): string | null {
  if (ABSOLUTE.test(value)) {
    return '…'
  }
  return isSafeFreeText(value) ? value : null
}

function joined(parts: readonly (string | null)[]): string | null {
  return parts.includes(null) ? null : parts.join('')
}

/** A fixed start, a raw path, then a fixed end that closes the line: the whole span is the path. */
function enclosedPath(body: string, start: string, end: string): string | null {
  return body.length >= start.length + end.length && body.endsWith(end)
    ? joined([start, maskedPath(body.slice(start.length, -end.length)), end])
    : null
}

function workingDirectoryEnvelope(body: string): string | null {
  const missing = body.indexOf(WORKING_DIRECTORY_MISSING, WORKING_DIRECTORY.length)
  if (missing === -1) {
    return enclosedPath(body, WORKING_DIRECTORY, WORKING_DIRECTORY_NOT_DIRECTORY)
  }
  const cwd = body.slice(WORKING_DIRECTORY.length, missing)
  const echoed = missing + WORKING_DIRECTORY_MISSING.length
  const tail = body.slice(echoed + cwd.length)
  // The diagnostic echoes the path, then only host facts close the line: a path that forged either
  // part leaves text the fixed tail cannot match.
  if (!body.startsWith(cwd, echoed) || !WORKING_DIRECTORY_TAIL.test(tail)) {
    return null
  }
  const path = maskedPath(cwd)
  return joined([WORKING_DIRECTORY, path, WORKING_DIRECTORY_MISSING, path, tail])
}

function localSpawnEnvelope(body: string): string | null {
  const wrapper = readSpawnWrapper(body, 0)
  if (!wrapper || wrapper.cwd !== undefined) {
    return null
  }
  const fieldsAt = body.indexOf(SHELL_FIELD, wrapper.end)
  const fields = `${SHELL_FIELD}${wrapper.shell}${CWD_FIELD}`
  const cwdStart = fieldsAt + fields.length
  const tailAt = body.lastIndexOf(ARCH_FIELD)
  if (fieldsAt === -1 || !body.startsWith(fields, fieldsAt) || tailAt < cwdStart) {
    return null
  }
  const cwd = body.slice(cwdStart, tailAt)
  const message = body.slice(wrapper.end, fieldsAt)
  const tail = body.slice(tailAt)
  // Neither path may repeat the diagnostic's keys, so neither can forge its echo.
  const forged = [wrapper.shell, cwd].some(
    (path) => path.includes(SHELL_FIELD) || path.includes(CWD_FIELD) || path.includes(ARCH_FIELD)
  )
  if (forged || !LOCAL_SPAWN_TAIL.test(tail) || !isSafeFreeText(message)) {
    return null
  }
  const shell = maskedPath(wrapper.shell)
  return joined([
    LOCAL_SHELL_WRAPPER,
    shell,
    WRAPPER_END,
    message,
    SHELL_FIELD,
    shell,
    CWD_FIELD,
    maskedPath(cwd),
    tail
  ])
}

function daemonSpawnEnvelope(body: string): string | null {
  const wrapper = readSpawnWrapper(body, 0)
  if (!wrapper || wrapper.cwd === undefined) {
    return null
  }
  const rest = body.slice(wrapper.end)
  const tailAt = rest.lastIndexOf(' (orca: ')
  if (
    tailAt === -1 ||
    !DAEMON_TAIL.test(rest.slice(tailAt)) ||
    !isSafeFreeText(rest.slice(0, tailAt))
  ) {
    return null
  }
  return joined([
    DAEMON_SHELL_WRAPPER,
    maskedPath(wrapper.shell),
    DAEMON_CWD,
    maskedPath(wrapper.cwd),
    WRAPPER_END,
    rest
  ])
}

function missingDaemonPathEnvelope(body: string): string | null {
  const head = MISSING_DAEMON_PATH_HEAD.exec(body)?.[0]
  const tailAt = body.lastIndexOf(MISSING_DAEMON_PATH_END)
  if (
    head === undefined ||
    tailAt < head.length ||
    !MISSING_DAEMON_PATH_TAIL.test(body.slice(tailAt))
  ) {
    return null
  }
  return joined([head, maskedPath(body.slice(head.length, tailAt)), body.slice(tailAt)])
}

/**
 * One line made safe, or null. A known producer's line is read by its complete fixed structure,
 * since it interpolates paths raw; any other line shows only when it can hold no path at all.
 */
function maskedLine(line: string): string | null {
  const lead = line.startsWith(ERROR_PREFIX) ? ERROR_PREFIX : ''
  const body = line.slice(lead.length)
  const masked = body.startsWith(WORKING_DIRECTORY)
    ? workingDirectoryEnvelope(body)
    : body.startsWith(WORKING_DIRECTORY_CANCELED_START)
      ? enclosedPath(body, WORKING_DIRECTORY_CANCELED_START, WORKING_DIRECTORY_CANCELED)
      : body.startsWith(LOCAL_SHELL_WRAPPER)
        ? localSpawnEnvelope(body)
        : body.startsWith(DAEMON_SHELL_WRAPPER)
          ? daemonSpawnEnvelope(body)
          : body.startsWith(MISSING_DAEMON_PATH_START)
            ? missingDaemonPathEnvelope(body)
            : isSafeFreeText(body)
              ? body
              : null
  return masked === null ? null : lead + masked
}

/** The path without its trailing separators, walking back once. */
function withoutTrailingSeparators(path: string): string {
  let end = path.length
  while (end > 0 && (path[end - 1] === '/' || path[end - 1] === '\\')) {
    end--
  }
  return path.slice(0, end)
}

// Where the worktree root's last segment ends: not before more of a sibling's name.
const SEGMENT_END = /^(?:$|[/\\\s"'`,;:)\]}]|\.(?:$|\s))/

/** The worktree root as its folder name, wherever its last segment ends; siblings stay absolute. */
function withWorktreeFolder(line: string, root: string, base: string): string {
  let out = ''
  let from = 0
  for (let at = line.indexOf(root); at !== -1; at = line.indexOf(root, at + 1)) {
    const end = at + root.length
    if (at >= from && SEGMENT_END.test(line.slice(end, end + 2))) {
      out += `${line.slice(from, at)}${base}`
      from = end
    }
  }
  return out + line.slice(from)
}

function lastPathSegment(path: string): string {
  return path.split(/[\\/]/).findLast((part) => part !== '') ?? ''
}

/**
 * Host English made safe to send and show: no credentials, stack frames, or host paths; the
 * worktree path becomes its folder name. Lines are judged one by one and joined only after, at
 * most three; when any line may name a host path, the whole detail is hidden.
 */
export function sanitizeCreateWarningDetail(text: string, worktreePath: string): string {
  const root = withoutTrailingSeparators(worktreePath)
  const base = lastPathSegment(root)
  // Matched literally: the path may hold regex metacharacters.
  const forms = base === '' ? [] : [...new Set([root, root.replaceAll('\\', '/')])]
  const lines = redactString(text)
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '' && !STACK_FRAME.test(line))
    .slice(0, 3)
    .map((line) =>
      maskedLine(
        forms.reduce(
          (current, form) => (form.length >= 2 ? withWorktreeFolder(current, form, base) : current),
          line.trim()
        )
      )
    )
  return lines.includes(null) ? HIDDEN_HOST_PATHS_DETAIL : boundCreateWarningText(lines.join(' '))
}
