import { isTuiAgent, TUI_AGENT_CONFIG } from '../../agent-launch/catalog/tui-agent-config'
import type { AgentStartupShell } from '../../agent-launch/startup/tui-agent-startup-shell'
import { sliceAtCodeUnitLimit } from '../../text/surrogate-safe-text-slice'
import { isPlainRecord } from '../../validation/plain-record'
import { wrapTerminalBracketedPasteText } from '../input/terminal-bracketed-paste-text'
import type {
  TerminalAgentQuickCommand,
  TerminalCommandQuickCommand,
  TerminalQuickCommand,
  TerminalQuickCommandAction,
  TerminalQuickCommandScope
} from './terminal-quick-command-types'
import { joinShellLines, readHereDocumentScript } from './terminal-quick-command-line-join'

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

/** Sets aside commands for agents this version can't run, so removing an agent or a rollback can't delete them. */
export function loadTerminalQuickCommands(settings: {
  terminalQuickCommands?: unknown
  terminalQuickCommandsUnavailable?: unknown
}): {
  terminalQuickCommands: TerminalQuickCommand[]
  terminalQuickCommandsUnavailable?: unknown[]
} {
  const saved = [settings.terminalQuickCommands, settings.terminalQuickCommandsUnavailable].flatMap(
    (list): unknown[] => (Array.isArray(list) ? list : [])
  )
  const unavailable = saved.filter(isUnavailableAgentQuickCommand)
  return {
    terminalQuickCommands: normalizeTerminalQuickCommands(
      saved.filter((item) => !isUnavailableAgentQuickCommand(item))
    ),
    terminalQuickCommandsUnavailable: unavailable.length > 0 ? unavailable : undefined
  }
}

function isUnavailableAgentQuickCommand(item: unknown): boolean {
  return (
    isPlainRecord(item) &&
    item.action === 'agent-prompt' &&
    typeof item.agent === 'string' &&
    !supportsTerminalAgentQuickCommand(item.agent)
  )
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

export function buildTerminalQuickCommandInput({
  command,
  appendEnter
}: TerminalCommandQuickCommand): string {
  // `flattenTerminalQuickCommand` leaves a line break only when the terminal takes a bracketed paste.
  const input = LINE_BREAK_RE.test(command) ? wrapTerminalBracketedPasteText(command) : command
  return appendEnter ? `${input}\r` : input
}

const LINE_BREAK_RE = /\r\n|\r|\n/
// Escapes, quoted runs and `#` lines, which the joiner drops, match first: only a bare `^` continues a cmd line.
const CMD_TEXT_OR_CONTINUATION_RE =
  /(^[^\S\n]*#.*$|\^.|"[^"\n]*(?:"|$))|\^\n(?![^\S\n]*(?:#|$))([^\S\n]*)/gm

function joinCmdCaretContinuations(lines: string[]): string[] {
  return lines
    .join('\n')
    .replace(CMD_TEXT_OR_CONTINUATION_RE, (_, text, gap) => text ?? (gap ? ' ' : ''))
    .split('\n')
}

const CMD_COMMENT_LINE_RE = /^(?:#|::|@?\s*rem(?:$|\s+[^\s&|]))/i
// A condition, loop, comment or label reads the rest of the joined line as its own.
const CMD_TAKES_REST_OF_LINE_RE = /(?:^|[&|(])[\s@;,=]*(?::|(?:if|for|rem)\b)/i

/** Joins plain cmd.exe lines with `&`, or returns null when one line could run them differently. */
function joinPlainCmdLines(rawLines: string[]): string | null {
  const trimmed = rawLines.map((line) => line.trim())
  const lines = trimmed.filter((line) => line && !CMD_COMMENT_LINE_RE.test(line))
  const isPlain = lines.every((line, index) => {
    const unquoted = line.replace(/\^.|"[^"]*"/g, '.')
    return (
      !CMD_TAKES_REST_OF_LINE_RE.test(unquoted) &&
      !/^[&|]|[&|<>]$|"/.test(unquoted) &&
      !/[()]/.test(unquoted.replace(/\([^()]*\)/g, '')) &&
      // cmd expands every `%name%` before the first command runs, so a later line would see old values.
      (index === 0 || !/%[^%]+%/.test(line))
    )
  })
  return lines.length > 0 && isPlain && !trimmed.some((line) => line.endsWith('^'))
    ? lines.join('& ')
    : null
}

// Why: quick-command lines are independent shell commands; one shell command
// list prevents foreground programs from reading later lines as stdin.
export function flattenTerminalQuickCommand(
  command: TerminalCommandQuickCommand,
  hostPlatform?: NodeJS.Platform,
  shellFamily?: AgentStartupShell,
  keepQuotedLineBreaks = false,
  keepsBacktickBreaks = false,
  isNewShell = false
): TerminalCommandQuickCommand {
  if (!LINE_BREAK_RE.test(command.command)) {
    return command
  }
  const lines = command.command.split(LINE_BREAK_RE)
  if (keepQuotedLineBreaks) {
    const script = readHereDocumentScript(lines, hostPlatform, shellFamily)
    if (script !== null) {
      return { ...command, command: script }
    }
  }
  const isCmd = hostPlatform === 'win32' && shellFamily === 'cmd'
  // An open pane may run another shell inside cmd, where `&` starts a background job.
  const plainCmdLine = isCmd && isNewShell ? joinPlainCmdLines(lines) : null
  if (plainCmdLine !== null) {
    return { ...command, command: plainCmdLine }
  }
  const joined = joinShellLines(
    isCmd ? joinCmdCaretContinuations(lines) : lines,
    hostPlatform,
    shellFamily,
    keepQuotedLineBreaks,
    keepsBacktickBreaks
  )
  // A template of only `#` lines runs nothing, but Insert still has to type it.
  const isUnjoinedTemplate = !joined && !command.appendEnter
  return {
    ...command,
    command: isUnjoinedTemplate
      ? lines
          .map((line) => line.trim())
          .filter(Boolean)
          .join('; ')
      : joined
  }
}

/** For a new terminal whose host reports only its default shell: a project's own runtime can swap
 * PowerShell and WSL, so the default counts only when both read the lines alike. A default of cmd
 * never counts: WSL reads a trailing `^` as text. */
export function flattenTerminalQuickCommandForReportedShell(
  command: TerminalCommandQuickCommand,
  hostPlatform?: NodeJS.Platform,
  reportedShellFamily?: AgentStartupShell
): TerminalCommandQuickCommand {
  if (reportedShellFamily !== 'powershell' && reportedShellFamily !== 'posix') {
    return flattenTerminalQuickCommand(command, hostPlatform)
  }
  // A guessed shell must not change which join is picked, or trailing comments swallow later commands.
  const forPowerShell = flattenTerminalQuickCommand(
    command,
    hostPlatform,
    'powershell',
    false,
    true
  )
  const forPosix = flattenTerminalQuickCommand(command, hostPlatform, 'posix', false, true)
  return forPowerShell.command === forPosix.command
    ? forPowerShell
    : flattenTerminalQuickCommand(command, hostPlatform)
}
