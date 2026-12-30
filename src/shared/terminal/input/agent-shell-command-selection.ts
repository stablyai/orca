export type TerminalTextLine = { row: number; text: string }

export type AgentShellCommandLine = { row: number; command: string }

export type AgentShellCommandResponse = {
  // The user turn the response follows; null when the scanned text has none.
  boundary: TerminalTextLine | null
  // Top to bottom; never empty.
  commands: AgentShellCommandLine[]
}

export type TerminalBufferType = 'normal' | 'alternate'

// Where a remembered reply's user turn is now: its line, 'gone' once trimmed or rewritten, or null if it had none.
export type AgentShellReplyAnchor = {
  bufferType: TerminalBufferType
  boundary: TerminalTextLine | 'gone' | null
}

// Indented or bulleted, because a column-0 `!` is the user's own shell-mode turn; lists and backticks are optional.
const SHELL_COMMAND_LINE_RE =
  /^(?=[\s⏺•●])\s*(?:[⏺•●]\s+)?(?:(?:[-*]|\d+[.)])\s+)?(`?)(!\s+\S.*?)\1\s*$/u
// Agent TUIs echo user turns at column 0 behind a prompt glyph; quotes inside a reply are indented.
const USER_TURN_LINE_RE = /^[>›❯]\s+\S/u
const ASSISTANT_BULLET_LINE_RE = /^[⏺•●]\s/u
const TOOL_OUTPUT_LINE_RE = /^(\s*)[⎿└]/u
const COMPOSER_RULE_LINE_RE = /^─{3,}/u
const COMPOSER_INPUT_LINE_RE = /^[>›❯!](?:\s|$)/u

// Normalized to `! cmd` because TUIs pad the prompt glyph with NBSPs.
export function parseAgentShellCommandLine(text: string): string | null {
  const match = SHELL_COMMAND_LINE_RE.exec(text)
  return match ? `! ${match[2].slice(1).trim()}` : null
}

// The newest response that has a `! cmd` line, with its commands top to bottom.
export function findLatestAgentShellCommandResponse(
  lines: readonly TerminalTextLine[]
): AgentShellCommandResponse | null {
  let latest: AgentShellCommandResponse | null = null
  let boundary: TerminalTextLine | null = null
  let commands: AgentShellCommandLine[] = []
  let inUserTurn = false
  let toolOutputIndent = -1
  const transcript = linesOutsideComposer(lines)
  // Why: agents that draw bullets or a ruled input box mark every reply, so an unmarked turn is still the user's text.
  const marksReplies =
    transcript.length < lines.length ||
    transcript.some((line) => ASSISTANT_BULLET_LINE_RE.test(line.text))
  const hasReplyCommands = (): boolean => commands.length > 0 && !(inUserTurn && marksReplies)
  for (const line of transcript) {
    const { row, text } = line
    if (USER_TURN_LINE_RE.test(text)) {
      latest = hasReplyCommands() ? { boundary, commands } : latest
      boundary = line
      commands = []
      inUserTurn = true
      toolOutputIndent = -1
      continue
    }
    const toolOutput = TOOL_OUTPUT_LINE_RE.exec(text)
    if (toolOutput) {
      toolOutputIndent = toolOutput[1].length
      continue
    }
    if (toolOutputIndent !== -1) {
      if (text === '' || text.search(/\S/u) > toolOutputIndent) {
        continue
      }
      toolOutputIndent = -1
    }
    // Why: a multi-line user turn is indented like a reply until the first assistant bullet.
    if (inUserTurn && ASSISTANT_BULLET_LINE_RE.test(text)) {
      commands = []
      inUserTurn = false
    }
    const command = parseAgentShellCommandLine(text)
    if (command !== null) {
      commands.push({ row, command })
    }
  }
  return hasReplyCommands() ? { boundary, commands } : latest
}

// Drops the ruled input box and the indented footer below it, whose hints also start with `! `.
function linesOutsideComposer(lines: readonly TerminalTextLine[]): TerminalTextLine[] {
  let region: 'transcript' | 'input' | 'footer' = 'transcript'
  return lines.filter(({ text }, index) => {
    const isRule = COMPOSER_RULE_LINE_RE.test(text)
    if (isRule && COMPOSER_INPUT_LINE_RE.test(lines[index + 1]?.text ?? '')) {
      region = 'input'
    } else if (isRule && region === 'input') {
      region = 'footer'
    } else if (region === 'footer' && /^\S/u.test(text)) {
      region = 'transcript'
    }
    return region === 'transcript'
  })
}

// Whether the response found now is the one a walk remembered; callers scan the whole buffer.
export function isSameAgentShellReply(
  remembered: AgentShellReplyAnchor,
  bufferType: TerminalBufferType,
  boundary: TerminalTextLine | null
): boolean {
  if (remembered.bufferType !== bufferType) {
    return false
  }
  if (boundary) {
    const previous = remembered.boundary
    return (
      previous !== null &&
      previous !== 'gone' &&
      previous.text === boundary.text &&
      // Why: a full-screen TUI repaints the transcript on other rows as it scrolls.
      (bufferType === 'alternate' || previous.row === boundary.row)
    )
  }
  // No user turn is left in the buffer, and a newer one would still be there, so the remembered reply continues.
  return (
    bufferType === 'alternate' || remembered.boundary === null || remembered.boundary === 'gone'
  )
}

// Starts over after the last one, so a command cleared from the prompt can be inserted again.
export function nextAgentShellCommand(
  response: AgentShellCommandResponse,
  insertedCommands: ReadonlySet<string>
): AgentShellCommandLine {
  return (
    response.commands.find((line) => !insertedCommands.has(line.command)) ?? response.commands[0]
  )
}
