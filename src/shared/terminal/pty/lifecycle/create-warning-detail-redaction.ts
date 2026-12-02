import { redactString } from '../../../observability/redactor'
import { boundCreateWarningText } from '../../../worktree/creation/create-warning-details'

const STACK_FRAME = /^\s*at\s/
/** Shown instead of a line whose host paths cannot be told apart from the text around them. */
export const HIDDEN_HOST_PATHS_DETAIL =
  "The error named this host's files, so its details are hidden."

// Absolute POSIX, drive-letter and UNC path starts.
const ABSOLUTE = /^(?:\/|[A-Za-z]:[\\/]|\\\\)/
const ABSOLUTE_SOURCE = String.raw`(?:\/|[A-Za-z]:[\\/]|\\\\)`
// A quoted path runs to its own closing quote, so another quote kind inside it stays in it.
const QUOTED_PATH = new RegExp(
  `"${ABSOLUTE_SOURCE}[^"\\r\\n]*"|'${ABSOLUTE_SOURCE}[^'\\r\\n]*'|\`${ABSOLUTE_SOURCE}[^\`\\r\\n]*\``,
  'g'
)
// A bare path starts after whitespace or a delimiter; an apostrophe inside a word and balanced
// parentheses stay in it. Windows paths often hold spaces, so one runs to the next separator.
const BARE_PATH = new RegExp(
  [
    String.raw`(^|[\s(\[{=,:"'\x60])`,
    String.raw`(?:\/(?:[^\s"'\x60()\[\]{},;]|'(?=\w)|\([^()\s]*\))+`,
    String.raw`|(?:[A-Za-z]:[\\/]|\\\\)(?:[^"'\x60,;()\r\n]|'(?=\w)|\([^()\r\n]*\))*)`
  ].join(''),
  'g'
)
// Spawn diagnostics (formatLocalPtyEnvironmentDiag) list unquoted fields, so a path may hold
// ", " or ")": each field runs to the next known key.
const DIAGNOSTIC_START = /\((shell|cwd): /g
const DIAGNOSTIC_CWD = ', cwd: '
const DIAGNOSTIC_END = ', arch: '
// The spawn wrappers quote their paths, which may hold quotes themselves: they end at a fixed suffix.
const LOCAL_SHELL_WRAPPER = 'Failed to spawn shell "'
const DAEMON_SHELL_WRAPPER = 'Daemon failed to spawn shell "'
const DAEMON_CWD = '" with cwd "'
const WRAPPER_END = '": '

function maskedValue(value: string): string {
  return ABSOLUTE.test(value) ? '…' : value
}

/** The spawn wrapper at the line's start with its quoted paths masked; null when it is cut short. */
function withoutWrapperPaths(line: string): string | null {
  const lead = line.startsWith('Error: ') ? 'Error: ' : ''
  const rest = line.slice(lead.length)
  if (rest.startsWith(DAEMON_SHELL_WRAPPER)) {
    const cwd = rest.indexOf(DAEMON_CWD, DAEMON_SHELL_WRAPPER.length)
    const end = cwd === -1 ? -1 : rest.indexOf(WRAPPER_END, cwd + DAEMON_CWD.length)
    if (end === -1) {
      return null
    }
    const shell = maskedValue(rest.slice(DAEMON_SHELL_WRAPPER.length, cwd))
    const dir = maskedValue(rest.slice(cwd + DAEMON_CWD.length, end))
    return `${lead}${DAEMON_SHELL_WRAPPER}${shell}${DAEMON_CWD}${dir}${rest.slice(end)}`
  }
  if (rest.startsWith(LOCAL_SHELL_WRAPPER)) {
    const end = rest.indexOf(WRAPPER_END, LOCAL_SHELL_WRAPPER.length)
    if (end === -1) {
      return null
    }
    const shell = maskedValue(rest.slice(LOCAL_SHELL_WRAPPER.length, end))
    return `${lead}${LOCAL_SHELL_WRAPPER}${shell}${rest.slice(end)}`
  }
  return line
}

/** Diagnostic `(shell: …, cwd: …, arch: …)` fields with absolute values masked; null when cut short. */
function withoutDiagnosticPaths(line: string): string | null {
  let out = ''
  let from = 0
  DIAGNOSTIC_START.lastIndex = 0
  for (let field = DIAGNOSTIC_START.exec(line); field; field = DIAGNOSTIC_START.exec(line)) {
    const valueStart = field.index + field[0].length
    const end = line.indexOf(DIAGNOSTIC_END, valueStart)
    if (end === -1) {
      return null
    }
    let fields = `cwd: ${maskedValue(line.slice(valueStart, end))}`
    if (field[1] === 'shell') {
      const cwd = line.lastIndexOf(DIAGNOSTIC_CWD, end)
      if (cwd < valueStart) {
        return null
      }
      fields = `shell: ${maskedValue(line.slice(valueStart, cwd))}, cwd: ${maskedValue(line.slice(cwd + DIAGNOSTIC_CWD.length, end))}`
    }
    out += `${line.slice(from, field.index)}(${fields}`
    from = end
    DIAGNOSTIC_START.lastIndex = end
  }
  return out + line.slice(from)
}

/** Host paths other than the worktree's say who and where the user is; they become "…". */
function withoutHostPaths(line: string): string {
  const fielded = withoutDiagnosticPaths(line)
  const wrapped = fielded === null ? null : withoutWrapperPaths(fielded)
  if (wrapped === null) {
    return HIDDEN_HOST_PATHS_DETAIL
  }
  return wrapped
    .replace(QUOTED_PATH, (match) => `${match[0]}…${match[0]}`)
    .replace(BARE_PATH, (match: string, lead: string) => {
      // A sentence's closing period is not part of its path.
      const trailing = /[.:]+$/.exec(match)?.[0] ?? ''
      return `${lead}…${trailing}`
    })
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
  const lines = redactString(text)
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '' && !STACK_FRAME.test(line))
    .slice(0, 3)
    .map((line) =>
      withoutHostPaths(
        forms.reduce(
          (current, form) => (form.length >= 2 ? current.split(form).join(base) : current),
          line.trim()
        )
      )
    )
  // One line that hid its paths may leave related fragments in the others.
  return lines.includes(HIDDEN_HOST_PATHS_DETAIL)
    ? HIDDEN_HOST_PATHS_DETAIL
    : boundCreateWarningText(lines.join(' '))
}
