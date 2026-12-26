import { isTuiAgent, TUI_AGENT_CONFIG } from '../../agent-launch/catalog/tui-agent-config'
import { sliceAtCodeUnitLimit } from '../../text/surrogate-safe-text-slice'
import type {
  TerminalAgentQuickCommand,
  TerminalCommandQuickCommand,
  TerminalQuickCommand,
  TerminalQuickCommandAction,
  TerminalQuickCommandScope
} from './terminal-quick-command-types'

export const MAX_QUICK_COMMAND_ID_LENGTH = 80
export const MAX_QUICK_COMMAND_LABEL_LENGTH = 80
export const MAX_QUICK_COMMAND_REPO_ID_LENGTH = 200
export const MAX_QUICK_COMMAND_TERMINAL_TEXT_LENGTH = 4000
const REMOVED_PRESET_IDS = new Set(['default-pwd', 'default-git-status'])

const DEFAULT_TERMINAL_QUICK_COMMANDS: TerminalQuickCommand[] = []

export type TerminalQuickCommandMutation =
  | { type: 'upsert'; command: TerminalQuickCommand }
  | { type: 'delete'; id: string }

export function getDefaultTerminalQuickCommands(): TerminalQuickCommand[] {
  return DEFAULT_TERMINAL_QUICK_COMMANDS.map((command) => ({ ...command }))
}

function normalizeTerminalQuickCommandScope(input: unknown): TerminalQuickCommandScope {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { type: 'global' }
  }
  const record = input as Record<string, unknown>
  if (record.type !== 'repo') {
    return { type: 'global' }
  }
  const repoId = typeof record.repoId === 'string' ? record.repoId.trim() : ''
  if (!repoId) {
    return { type: 'global' }
  }
  return { type: 'repo', repoId: repoId.slice(0, MAX_QUICK_COMMAND_REPO_ID_LENGTH) }
}

export function getTerminalQuickCommandScope(
  command: TerminalQuickCommand
): TerminalQuickCommandScope {
  return normalizeTerminalQuickCommandScope(command.scope)
}

export function getTerminalQuickCommandAction(
  command: TerminalQuickCommand
): TerminalQuickCommandAction {
  return command.action === 'agent-prompt' ? 'agent-prompt' : 'terminal-command'
}

export function isTerminalAgentQuickCommand(
  command: TerminalQuickCommand
): command is TerminalAgentQuickCommand {
  return getTerminalQuickCommandAction(command) === 'agent-prompt'
}

export function supportsTerminalAgentQuickCommand(
  agent: unknown
): agent is TerminalAgentQuickCommand['agent'] {
  return isTuiAgent(agent) && TUI_AGENT_CONFIG[agent].promptInjectionMode !== 'stdin-after-start'
}

export function getTerminalQuickCommandBody(command: TerminalQuickCommand): string {
  return isTerminalAgentQuickCommand(command) ? command.prompt : command.command
}

export function isTerminalQuickCommandComplete(command: TerminalQuickCommand): boolean {
  return command.label.trim().length > 0 && getTerminalQuickCommandBody(command).trim().length > 0
}

export function normalizeTerminalQuickCommands(input: unknown): TerminalQuickCommand[] {
  if (!Array.isArray(input)) {
    return getDefaultTerminalQuickCommands()
  }

  const normalized: TerminalQuickCommand[] = []
  const seenIds = new Set<string>()

  for (const item of input) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      continue
    }
    const record = item as Record<string, unknown>
    const rawId = typeof record.id === 'string' ? record.id.trim() : ''
    if (REMOVED_PRESET_IDS.has(rawId)) {
      continue
    }
    const hasLabel = typeof record.label === 'string'
    const action: TerminalQuickCommandAction =
      record.action === 'agent-prompt' ? 'agent-prompt' : 'terminal-command'
    const hasCommand = typeof record.command === 'string'
    const hasPrompt = typeof record.prompt === 'string'
    // Settings save on every edit; retain incomplete rows while the user fills them in.
    if (!hasLabel && !hasCommand && !hasPrompt) {
      continue
    }
    const agent = supportsTerminalAgentQuickCommand(record.agent) ? record.agent : null
    if (action === 'agent-prompt' && agent === null) {
      continue
    }
    const label = hasLabel ? String(record.label).trim() : ''

    const idBase = rawId || `quick-command-${normalized.length + 1}`
    let id = idBase.slice(0, MAX_QUICK_COMMAND_ID_LENGTH)
    let suffix = 2
    while (seenIds.has(id)) {
      id = `${idBase.slice(0, MAX_QUICK_COMMAND_ID_LENGTH - 4)}-${suffix}`
      suffix += 1
    }
    seenIds.add(id)

    const base = {
      id,
      label: sliceAtCodeUnitLimit(label, MAX_QUICK_COMMAND_LABEL_LENGTH).trimEnd(),
      scope: normalizeTerminalQuickCommandScope(record.scope)
    }

    if (action === 'agent-prompt') {
      if (agent === null) {
        continue
      }
      const agentId = agent
      normalized.push({
        ...base,
        action: 'agent-prompt',
        agent: agentId,
        prompt: hasPrompt ? String(record.prompt).trimEnd() : ''
      })
    } else {
      const command = hasCommand ? String(record.command) : ''
      normalized.push({
        ...base,
        action: 'terminal-command',
        command: sliceAtCodeUnitLimit(command, MAX_QUICK_COMMAND_TERMINAL_TEXT_LENGTH).trimEnd(),
        appendEnter: record.appendEnter !== false
      })
    }
  }

  return normalized
}

function hasExactKeys(record: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(record)
  return actual.length === keys.length && keys.every((key) => Object.hasOwn(record, key))
}

function isNormalizedTerminalQuickCommandScope(
  value: unknown,
  expected: TerminalQuickCommandScope
): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  const scope = value as Record<string, unknown>
  if (expected.type === 'global') {
    return hasExactKeys(scope, ['type']) && scope.type === 'global'
  }
  return (
    hasExactKeys(scope, ['type', 'repoId']) &&
    scope.type === 'repo' &&
    scope.repoId === expected.repoId
  )
}

function isNormalizedTerminalQuickCommand(value: unknown, expected: TerminalQuickCommand): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  const command = value as Record<string, unknown>
  if (
    command.id !== expected.id ||
    command.label !== expected.label ||
    !isNormalizedTerminalQuickCommandScope(command.scope, expected.scope ?? { type: 'global' })
  ) {
    return false
  }
  if (isTerminalAgentQuickCommand(expected)) {
    return (
      hasExactKeys(command, ['id', 'label', 'action', 'agent', 'prompt', 'scope']) &&
      command.action === 'agent-prompt' &&
      command.agent === expected.agent &&
      command.prompt === expected.prompt
    )
  }
  return (
    hasExactKeys(command, ['id', 'label', 'action', 'command', 'appendEnter', 'scope']) &&
    command.action === 'terminal-command' &&
    command.command === expected.command &&
    command.appendEnter === expected.appendEnter
  )
}

// Reject normalization changes in authoritative full lists or the next mutation could persist silent loss.
export function parseNormalizedTerminalQuickCommands(
  input: unknown
): TerminalQuickCommand[] | null {
  if (!Array.isArray(input)) {
    return null
  }
  const normalized = normalizeTerminalQuickCommands(input)
  if (
    normalized.length !== input.length ||
    normalized.some((command, index) => !isNormalizedTerminalQuickCommand(input[index], command))
  ) {
    return null
  }
  return normalized
}

// Why: paired clients can edit settings concurrently. Applying one command at
// the host boundary preserves unrelated commands added by another client.
export function applyTerminalQuickCommandMutation(
  commands: readonly TerminalQuickCommand[],
  mutation: TerminalQuickCommandMutation
): TerminalQuickCommand[] {
  if (mutation.type === 'delete') {
    return commands.filter((command) => command.id !== mutation.id)
  }
  const existingIndex = commands.findIndex((command) => command.id === mutation.command.id)
  if (existingIndex === -1) {
    return [...commands, mutation.command]
  }
  return commands.map((command, index) => (index === existingIndex ? mutation.command : command))
}

export function buildTerminalQuickCommandInput(command: TerminalCommandQuickCommand): string {
  return command.appendEnter ? `${command.command}\r` : command.command
}

const LINE_BREAK_RE = /\r\n|\r|\n/
// Matches quoted text first, so that a `#` line inside a string is kept; `#>` closes a PowerShell comment.
const QUOTED_TEXT_OR_COMMENT_LINE_RE =
  /\\[\s\S]|'[^']*'|"(?:\\[\s\S]|[^"\\])*"|^[^\S\n]*(#)(?!>).*$/gm
const LINE_CONTINUATION_RE = /(?<!\\)((?:\\\\)*)\\\n/g
const THEN_KEYWORD_RE = /(?:^|[;&|(])[^\S\n]*then\b/m
// Shell grammar rejects `;` after an unescaped operator, or after a word that opens a block.
const ENDS_WITH_OPERATOR_RE = /(?<!\\)(?:\\\\)*[|&;]$/
const ENDS_WITH_BLOCK_OPENER_RE = /(?:^|[;&|(])\s*(?:then|do|[{(])$|\)\s*[{(]$/
const ENDS_WITH_ELSE_RE = /(?:^|[;&|(])\s*else$/
const OPENS_CASE_RE = /(?:^|[;&|({]|\b(?:then|do|else)\s)\s*case\s.*\sin$/
const ENDS_CASE_BRANCH_RE = /(?<!\\)(?:\\\\)*;(?:;&?|&)$/
const CASE_PATTERN_RE = /^\(?[^()]*\)$/
const FUNCTION_HEADER_RE = /^(?:function\s+[^\s()]+(?:\s*\(\))?|[^\s()'"$]+\s*\(\))$/
const OPENS_ARRAY_RE = /(?:^|\s)[A-Za-z_]\w*\+?=\($/
const QUOTED_TEXT_RE = /\\.|'[^']*'|"(?:\\.|[^"\\])*"/g

/** Whether each line sits inside a multi-line array, where the shell takes words and no `;`. */
function findArrayLines(lines: string[]): boolean[] {
  let depth = 0
  return lines.map((line) => {
    if (depth === 0 && !OPENS_ARRAY_RE.test(line)) {
      return false
    }
    for (const paren of line.replace(QUOTED_TEXT_RE, '').match(/[()]/g) ?? []) {
      depth += paren === '(' ? 1 : -1
    }
    depth = Math.max(depth, 0)
    return depth > 0
  })
}

/** Whether each line is only a `case` pattern, such as `a|b)`. */
function findCasePatternLines(lines: string[]): boolean[] {
  let expectsPattern = false
  return lines.map((line) => {
    const isPattern = expectsPattern && CASE_PATTERN_RE.test(line)
    expectsPattern = OPENS_CASE_RE.test(line) || ENDS_CASE_BRANCH_RE.test(line)
    return isPattern
  })
}

function joinShellLines(rawLines: string[], hostPlatform: NodeJS.Platform | undefined): string {
  const script = rawLines
    .join('\n')
    .replace(QUOTED_TEXT_OR_COMMENT_LINE_RE, (match, comment?: string) => (comment ? '' : match))
  // On Windows a trailing backslash ends a path such as `cd C:\`.
  const isPosixHost = hostPlatform !== undefined && hostPlatform !== 'win32'
  const lines = (isPosixHost ? script.replace(LINE_CONTINUATION_RE, '$1') : script)
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
  // Fish has no `then`, and reads `else if` as one branch where `else; if` nests.
  const hasThen = THEN_KEYWORD_RE.test(script.replace(QUOTED_TEXT_OR_COMMENT_LINE_RE, ''))
  const arrayLines = findArrayLines(lines)
  const casePatternLines = findCasePatternLines(lines)
  return lines
    .map((line, index) => {
      if (index === lines.length - 1) {
        return line
      }
      const rejectsSemicolon =
        ENDS_WITH_OPERATOR_RE.test(line) ||
        ENDS_WITH_BLOCK_OPENER_RE.test(line) ||
        (hasThen && ENDS_WITH_ELSE_RE.test(line)) ||
        OPENS_CASE_RE.test(line) ||
        casePatternLines[index] ||
        arrayLines[index] ||
        (FUNCTION_HEADER_RE.test(line) && lines[index + 1].startsWith('{'))
      return `${line}${rejectsSemicolon ? ' ' : '; '}`
    })
    .join('')
}

// Why: quick-command lines are independent shell commands; one shell command
// list prevents foreground programs from reading later lines as stdin.
export function flattenTerminalQuickCommand(
  command: TerminalCommandQuickCommand,
  hostPlatform?: NodeJS.Platform
): TerminalCommandQuickCommand {
  if (!LINE_BREAK_RE.test(command.command)) {
    return command
  }
  return {
    ...command,
    command: joinShellLines(command.command.split(LINE_BREAK_RE), hostPlatform)
  }
}
