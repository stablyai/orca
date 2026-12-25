import { isCommandToolName } from '../native-chat/tools/native-chat-tool-activity'
import { escapeRegex } from '../text/regex-escaping'

/** How bot prompts launch this session's Orca CLI on POSIX shells; a login shell's PATH can name another install. */
export const ORCA_CLI_SHELL_LAUNCHER = '"${ORCA_CLI_COMMAND:-orca}"'

/** The launcher's absolute path as one plain word, as a local Codex bot is given it. */
const ORCA_CLI_PATH = String.raw`/(?:[\w./:=@,+-]*/)?orca(?:-dev|-ide)?`
const WHOLE_ORCA_CLI_PATH = new RegExp(`^${ORCA_CLI_PATH}$`)

/** By name only: a client can't know its host's launcher path, so this never approves a command. */
export function isOrcaCliPath(word: string): boolean {
  return WHOLE_ORCA_CLI_PATH.test(word)
}

// A run position: input start or a command separator, then any reserved word, env assignment or
// `timeout N` before the command. Quoted strings and escaped characters are consumed whole (quotes to the
// end when unclosed), so a launcher inside a quoted argument or after `\;` is never at a run position.
const RUN_PREFIX = String.raw`(?:^|[;&|(\n])(?:[ \t]*(?:(?:if|then|elif|else|do|while|until|!|\{)(?=[ \t])|[A-Za-z_]\w*=(?:[^\s;&|()'"\\]|\\.|'[^']*'|"(?:\\[\s\S]|[^"\\])*")*(?=[ \t])|timeout[ \t]+[^\s;&|()'"]+(?=[ \t])))*[ \t]*`
// The launcher is the whole program word: `"${ORCA_CLI_COMMAND:-orca}"-helper` runs another program.
const PROGRAM_WORD_END = String.raw`(?=[\s;&|()<>]|\\\r?\n|$)`
function atRunPosition(launcher: string): RegExp {
  return new RegExp(
    String.raw`(${RUN_PREFIX})(?:${launcher})${PROGRAM_WORD_END}|'[^']*(?:'|$)|"(?:\\[\s\S]|[^"\\])*(?:"|$)|\\[\s\S]`,
    'g'
  )
}
const SHELL_LAUNCHER = escapeRegex(ORCA_CLI_SHELL_LAUNCHER)
const SHELL_LAUNCHER_AT_RUN_POSITION = atRunPosition(SHELL_LAUNCHER)
const LAUNCHER_AT_RUN_POSITION = atRunPosition(`${SHELL_LAUNCHER}|${ORCA_CLI_PATH}`)

function plainLauncher(match: string, runPrefix: string | undefined): string {
  return runPrefix === undefined ? match : `${runPrefix}orca`
}

/** A shell tool's command as the owner reads it: the launcher reads `orca` where it runs, and a search for it stays as written. Display only.
 *  Never pass `shortensPath` for a permission ask: a repo can ship its own `orca`, so an ask shows which one runs. */
export function orcaCliDisplayToolInput(
  toolName: string | null | undefined,
  input: string,
  shortensPath = false
): string {
  const mayRunLauncher =
    input.includes(ORCA_CLI_SHELL_LAUNCHER) || (shortensPath && input.includes('/orca'))
  return mayRunLauncher && isCommandToolName(toolName ?? '')
    ? input.replace(
        shortensPath ? LAUNCHER_AT_RUN_POSITION : SHELL_LAUNCHER_AT_RUN_POSITION,
        plainLauncher
      )
    : input
}
