import { quoteStartupArg } from '../../agent-launch/startup/tui-agent-startup-shell'
import {
  quoteCmdDoubleQuoted,
  quotePosixShell,
  quotePosixShellUnlessPlain
} from './shell-argument-quoting'

/** `windows` reads a Windows path in an unknown shell or an agent; `git-bash` is any POSIX shell given one. */
export type TerminalTargetShell = 'posix' | 'windows' | 'powershell' | 'cmd' | 'git-bash'

// Live inside double quotes in PowerShell, cmd or Git Bash; a trailing backslash escapes the closing quote.
const LIVE_IN_DOUBLE_QUOTES_RE = /["$`%!\u201C\u201D\u201E]|\\$/

// Quote for the receiving shell, not client OS; Windows-to-Linux SSH drops need POSIX escaping.
export function shellEscapePath(path: string, targetShell: TerminalTargetShell): string {
  if (targetShell === 'posix') {
    return quotePosixShellUnlessPlain(path)
  }
  if (targetShell === 'git-bash') {
    // Bash drops bare backslashes and halves a UNC path's leading pair in double quotes.
    return LIVE_IN_DOUBLE_QUOTES_RE.test(path) || path.startsWith('\\\\')
      ? quotePosixShell(path)
      : quoteCmdDoubleQuoted(path)
  }
  if (/^[a-zA-Z0-9_./@:\\-]+$/.test(path)) {
    return path
  }
  // Plain double quotes read the same in every Windows shell, so a wrong shell guess stays harmless.
  return targetShell === 'windows' || !LIVE_IN_DOUBLE_QUOTES_RE.test(path)
    ? quoteCmdDoubleQuoted(path)
    : quoteStartupArg(path, targetShell)
}
