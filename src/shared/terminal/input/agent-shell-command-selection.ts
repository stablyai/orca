export type TerminalTextLine = { row: number; text: string }

export type AgentShellCommandInsertState = {
  responseKey: string
  insertedCommands: ReadonlySet<string>
}

export type AgentShellCommandSelection = {
  command: string
  responseKey: string
  row: number
}

// An optional assistant bullet, then `! cmd`, optionally wrapped in one pair of backticks.
const SHELL_COMMAND_LINE_RE = /^\s*(?:[⏺•●]\s+)?(`?)(!\s+\S.*?)\1\s*$/u
// Agent TUIs echo the user's own turns behind a prompt glyph; those turns separate responses.
const USER_TURN_LINE_RE = /^\s*[>›❯]\s+\S/u

// Normalized to `! cmd` because TUIs pad the prompt glyph with NBSPs, and echoes must compare equal.
export function parseAgentShellCommandLine(text: string): string | null {
  const match = SHELL_COMMAND_LINE_RE.exec(text)
  return match ? `! ${match[2].slice(1).trim()}` : null
}

// Topmost not-yet-inserted `! cmd` of the newest response, so repeated presses walk it top to bottom.
export function selectAgentShellCommand(
  lines: readonly TerminalTextLine[],
  previous: AgentShellCommandInsertState | null
): AgentShellCommandSelection | null {
  let lastCommandIndex = -1
  for (let index = lines.length - 1; index >= 0; index--) {
    if (parseAgentShellCommandLine(lines[index].text) !== null) {
      lastCommandIndex = index
      break
    }
  }
  if (lastCommandIndex === -1) {
    return null
  }
  let boundaryIndex = -1
  for (let index = lastCommandIndex - 1; index >= 0; index--) {
    if (USER_TURN_LINE_RE.test(lines[index].text)) {
      boundaryIndex = index
      break
    }
  }
  const boundary = boundaryIndex === -1 ? null : lines[boundaryIndex]
  const responseKey = boundary ? `${boundary.row}:${boundary.text}` : 'start'
  // Why: running an inserted command echoes `! cmd` below the response, so skip what was already inserted.
  const inserted =
    previous?.responseKey === responseKey ? previous.insertedCommands : new Set<string>()
  for (let index = boundaryIndex + 1; index < lines.length; index++) {
    const command = parseAgentShellCommandLine(lines[index].text)
    if (command !== null && !inserted.has(command)) {
      return { command, responseKey, row: lines[index].row }
    }
  }
  return null
}
