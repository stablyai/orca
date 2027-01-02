import { quoteStartupArg } from '../../agent-launch/startup/tui-agent-startup-shell'
import { quotePowerShellEscapedDoubleQuotedLiteral } from './powershell-native-argument'
import {
  quoteCmdDoubleQuoted,
  quotePosixShell,
  quotePosixShellUnlessPlain
} from './shell-argument-quoting'

/** `windows` reads a Windows path in an agent; `windows-remote` is a paired Windows shell whose family is unknown; `git-bash` is any POSIX shell given one. */
export type TerminalTargetShell =
  | 'posix'
  | 'windows'
  | 'windows-remote'
  | 'powershell'
  | 'cmd'
  | 'git-bash'

// What each shell still interprets inside double quotes; at the cmd prompt a lone % never expands.
const LIVE_IN_DOUBLE_QUOTES_RE = {
  powershell: /["$`\u201C\u201D\u201E]/,
  'windows-remote': /["$`\u201C\u201D\u201E]/,
  cmd: /"|%[^%]+%|\\$/,
  'git-bash': /["$`!]|\\$|^\\\\/
}

// fish single quotes halve `\\` and read `\'` as an apostrophe; a lone backslash is literal in every shell.
const FISH_MISREADS_SINGLE_QUOTED_RE = /\\(?:[\\']|$)/

// Quote for the receiving shell, not client OS; Windows-to-Linux SSH drops need POSIX escaping.
export function shellEscapePath(path: string, targetShell: TerminalTargetShell): string {
  if (targetShell === 'posix') {
    return FISH_MISREADS_SINGLE_QUOTED_RE.test(path)
      ? quoteStartupArg(path, 'posix')
      : quotePosixShellUnlessPlain(path)
  }
  // Bash drops bare backslashes, so Git Bash always gets quotes; leading `@` is PowerShell splatting.
  if (targetShell !== 'git-bash' && !path.startsWith('@') && /^[a-zA-Z0-9_./@:\\-]+$/.test(path)) {
    return path
  }
  // Every Windows shell accepts plain double quotes; use its own quoting only where they would change the name.
  if (targetShell === 'windows' || !LIVE_IN_DOUBLE_QUOTES_RE[targetShell].test(path)) {
    return quoteCmdDoubleQuoted(path)
  }
  if (targetShell === 'windows-remote') {
    return quotePowerShellEscapedDoubleQuotedLiteral(path)
  }
  if (targetShell === 'git-bash') {
    return path.includes("'") || path.endsWith('\\')
      ? quoteStartupArg(path, 'posix')
      : quotePosixShell(path)
  }
  return quoteStartupArg(path, targetShell)
}
