/** Bracketed paste preserves embedded prompt newlines; raw LF can submit an unfinished quote into PS2.
 * Wrap only multiline input to paste-enabled readers, then submit with CR; single-line input keeps the raw path. */

/** Half of macOS MAX_CANON: a single typed line this long survived every canonical-mode write
 *  measured, and 1 KiB did not. Also the cap on each line of a multi-line one. */
export const TYPED_STARTUP_LINE_PROMPT_BUDGET_BYTES = 512

const BRACKETED_PASTE_START = '\x1b[200~'
const BRACKETED_PASTE_END = '\x1b[201~'
// Enter sends CR; raw-mode LF is Ctrl+J, which users may rebind.
const STARTUP_COMMAND_SUBMIT = '\r'

export type StartupCommandSubmissionOptions = {
  /** Only wrap for paste-enabled readers; unsupported shells display the escape markers literally. */
  bracketedPasteSafe: boolean
}

/** Fish needs the ready barrier: startup terminal queries consume early paste bytes as literal text (verified fish 4.7).
 * Bash/zsh readers handle buffered paste; daemon/relay hosts already wait for fish readiness. */
export function isBracketedPasteSafeShell(args: {
  shellName: string
  waitsForShellReady: boolean
}): boolean {
  const name = args.shellName.toLowerCase()
  if (name === 'bash' || name === 'zsh') {
    return true
  }
  return name === 'fish' && args.waitsForShellReady
}

/** Raw C0/DEL bytes edit or abort a PTY line (Ctrl-C/U/W, ESC sequences, TAB completion, cmd CR/LF). */
export function hasControlByte(line: string): boolean {
  for (let i = 0; i < line.length; i += 1) {
    const code = line.charCodeAt(i)
    if (code < 0x20 || code === 0x7f) {
      return true
    }
  }
  return false
}

const LINE_BREAK_RE = /\r\n|\r|\n/

/** For shells that cannot take the lines as one unit: a raw line break lets a foreground program read the later lines. */
export function joinStartupCommandLines(command: string): string {
  if (!LINE_BREAK_RE.test(command)) {
    return command
  }
  return command
    .split(LINE_BREAK_RE)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join('; ')
}

/** Only POSIX hosts deliver several lines as one unit; the lines are joined for any other or unknown host. */
export function multilineStartupCommandForHost(
  command: string,
  hostPlatform: NodeJS.Platform | undefined
): string {
  return hostPlatform === undefined || hostPlatform === 'win32'
    ? joinStartupCommandLines(command)
    : command.replace(/\r\n?/g, '\n')
}

export function buildStartupCommandSubmission(
  command: string,
  { bracketedPasteSafe }: StartupCommandSubmissionOptions
): string {
  // Replace the terminator: LF is Ctrl+J and CRLF would submit twice.
  const body = command.replace(/\r\n$|\r$|\n$/, '')
  if (bracketedPasteSafe && (body.includes('\n') || body.includes('\r'))) {
    // Strip embedded paste-end markers so bracketed paste stays balanced.
    const safeBody = body.replaceAll(BRACKETED_PASTE_END, '')
    return `${BRACKETED_PASTE_START}${safeBody}${BRACKETED_PASTE_END}${STARTUP_COMMAND_SUBMIT}`
  }
  // Without bracketed paste each interior newline submits; use CR instead of remappable Ctrl+J.
  return `${body.replace(/\r?\n/g, STARTUP_COMMAND_SUBMIT)}${STARTUP_COMMAND_SUBMIT}`
}
