import {
  COMMAND_TOKEN_SCAN_MAX_CHARS,
  getCommandTokenPathBasename
} from '../shell/command-resolution/command-token-scanner'
import { tokenizeCommandLine } from '../agent-status/process/agent-command-line-entrypoint'
import {
  CLI_GLOBAL_VALUE_FLAGS,
  findCliCommandIndex,
  isCliSwitchValueOn
} from './cli-argument-boundary'

// The published launcher names per platform, plus the dev build's.
const ORCA_CLI_BASENAME = /^orca(?:-dev|-ide)?(?:\.cmd|\.exe)?$/i
const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/
const STANDALONE_REDIRECTION = /^(?:\d*(?:>>?|<>|<<-?|<<<|<)|&>>?)$/
const ATTACHED_REDIRECTION = /^(?:\d*(?:>>?|<>|<<-?|<<<|<)|&>>?).+$/

function stripShellRedirections(tokens: readonly string[]): string[] {
  const cleaned: string[] = []
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (STANDALONE_REDIRECTION.test(token)) {
      index += 1
      continue
    }
    if (ATTACHED_REDIRECTION.test(token)) {
      continue
    }
    cleaned.push(token)
  }
  return cleaned
}

function hasEnabledHelpFlag(args: readonly string[]): boolean {
  let help = false
  for (const token of args) {
    if (token === '--help') {
      help = true
    } else if (token.startsWith('--help=')) {
      help = isCliSwitchValueOn(token.slice('--help='.length))
    }
  }
  return help
}

/** The arguments of each `orca ...` a shell command line runs, in order. Quoted text is an argument, never a command. */
export function orcaCliInvocations(command: string): string[][] {
  const invocations: string[][] = []
  for (const segment of splitUnquotedSegments(command.slice(0, COMMAND_TOKEN_SCAN_MAX_CHARS))) {
    const tokens = tokenizeCommandLine(segment)
    let index = 0
    while (index < tokens.length && ENV_ASSIGNMENT.test(tokens[index])) {
      index += 1
    }
    const binary = tokens[index]
    if (binary !== undefined && ORCA_CLI_BASENAME.test(getCommandTokenPathBasename(binary))) {
      invocations.push(stripShellRedirections(tokens.slice(index + 1)))
    }
  }
  return invocations
}

/** Canonical form a child row carries for a worker wait; raw commands outgrow the operation preview. */
export const ORCA_ORCHESTRATION_WAIT_COMMAND = 'orca orchestration check --wait'

const ORCHESTRATION_CHECK_PATHS: readonly (readonly string[])[] = [['orchestration', 'check']]

/** A command that blocks on `orca orchestration check --wait` is waiting on worker agents, not monitoring. */
export function runsOrcaOrchestrationWait(command: unknown): boolean {
  return (
    typeof command === 'string' &&
    command.includes('orchestration') &&
    orcaCliInvocations(command).some(
      (args) =>
        !hasEnabledHelpFlag(args) &&
        findCliCommandIndex(args, ORCHESTRATION_CHECK_PATHS, CLI_GLOBAL_VALUE_FLAGS) !== -1 &&
        args.includes('--wait')
    )
  )
}

/** Splits a command line at `&&`, `||`, `;`, `|` and newlines outside quotes while keeping redirections and escaped quotes intact. */
function splitUnquotedSegments(commandLine: string): string[] {
  const segments: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null
  let prevWasEscaped = false
  for (let index = 0; index < commandLine.length; index += 1) {
    const char = commandLine[index]
    if (quote !== "'" && char === '\\' && index + 1 < commandLine.length) {
      const next = commandLine[index + 1]
      if (quote === null || next === '"' || next === '\\') {
        current += char + next
        index += 1
        prevWasEscaped = true
        continue
      }
    }
    if (quote === null && (char === '"' || char === "'")) {
      quote = char
    } else if (quote === char) {
      quote = null
    } else if (quote === null && (char === ';' || char === '|' || char === '&' || char === '\n')) {
      const isRedirectionAmpersand =
        char === '&' &&
        ((!prevWasEscaped && (commandLine[index - 1] === '>' || commandLine[index - 1] === '<')) ||
          commandLine[index + 1] === '>')
      if (!isRedirectionAmpersand) {
        segments.push(current)
        current = ''
        prevWasEscaped = false
        continue
      }
    }
    current += char
    prevWasEscaped = false
  }
  segments.push(current)
  return segments
}
