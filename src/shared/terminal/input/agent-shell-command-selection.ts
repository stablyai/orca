export type TerminalTextLine = { row: number; text: string }

export type AgentShellCommandLine = { row: number; command: string }

export type AgentShellCommandResponse = {
  // The user turn the response follows; null when none is in view.
  boundary: TerminalTextLine | null
  commands: AgentShellCommandLine[]
}

// An optional assistant bullet, then `! cmd`, optionally wrapped in one pair of backticks.
const SHELL_COMMAND_LINE_RE = /^\s*(?:[⏺•●]\s+)?(`?)(!\s+\S.*?)\1\s*$/u
// Agent TUIs echo user turns at column 0 behind a prompt glyph; quotes inside a reply are indented.
const USER_TURN_LINE_RE = /^[>›❯]\s+\S/u

// Normalized to `! cmd` because TUIs pad the prompt glyph with NBSPs, and echoes must compare equal.
export function parseAgentShellCommandLine(text: string): string | null {
  const match = SHELL_COMMAND_LINE_RE.exec(text)
  return match ? `! ${match[2].slice(1).trim()}` : null
}

// The newest response that has a `! cmd` line, with its commands top to bottom.
export function findLatestAgentShellCommandResponse(
  lines: readonly TerminalTextLine[]
): AgentShellCommandResponse | null {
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
  const commands: AgentShellCommandLine[] = []
  for (let index = boundaryIndex + 1; index < lines.length; index++) {
    const command = parseAgentShellCommandLine(lines[index].text)
    if (command !== null) {
      commands.push({ row: lines[index].row, command })
    }
  }
  return { boundary: boundaryIndex === -1 ? null : lines[boundaryIndex], commands }
}

// Skips what was already inserted: running a command echoes `! cmd` below the response.
export function nextAgentShellCommand(
  response: AgentShellCommandResponse,
  insertedCommands: ReadonlySet<string>
): AgentShellCommandLine | null {
  return response.commands.find((line) => !insertedCommands.has(line.command)) ?? null
}
