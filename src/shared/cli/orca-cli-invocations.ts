import { shellSegments } from '../shell/command-resolution/shell-segments'
import {
  COMMAND_TOKEN_SCAN_MAX_CHARS,
  getCommandTokenPathBasename
} from '../shell/command-resolution/command-token-scanner'
import { CLI_GLOBAL_VALUE_FLAGS, findCliCommandIndex } from './cli-argument-boundary'
import { orcaCliDisplayToolInput } from './orca-cli-display-command'

// The published launcher names per platform, plus the dev build's.
export const ORCA_CLI_BASENAME = /^orca(?:-dev|-ide)?(?:\.cmd|\.exe)?$/i
const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/
const TIMEOUT_VALUE_FLAG = /^(?:-[sk]|--signal|--kill-after)$/

const SHELL_WORD = String.raw`(?:\\(?:\r\n|[\s\S])|'[^']*(?:'|$)|"(?:\\[\s\S]|[^"\\])*(?:"|\\?$)|[^\s;&|<>'"\\])+`
// In order: line continuation, comment, redirection with its operand, word, command separator.
const SHELL_PIECE = new RegExp(
  String.raw`\\\r?\n|#[^\n]*|(?:\d+|&)?(?:<<<|<<-?|<>|>>|>\||[<>])&?[ \t]*(?:(?!#)${SHELL_WORD})?|(${SHELL_WORD})|([;&|\n])`,
  'g'
)
// A backslash before any other character stays, so Windows paths survive.
const SHELL_QUOTING = /\\(?:\r?\n|([\s;&|<>'"\\#]))|'([^']*)'?|"((?:\\[\s\S]|[^"\\])*)(?:"|\\?$)/g

/** The arguments of each `orca ...` a shell command line runs, in order. Quoted text is an argument, never a command. */
export function orcaCliInvocations(command: string): string[][] {
  const invocations: string[][] = []
  for (const words of shellCommands(command.slice(0, COMMAND_TOKEN_SCAN_MAX_CHARS))) {
    const tokens = words.map(unquoteShellWord)
    let index = 0
    while (index < tokens.length) {
      const base = getCommandTokenPathBasename(tokens[index]!)
      if (ENV_ASSIGNMENT.test(words[index]!)) {
        index += 1
      } else if (base === 'timeout' || base === 'gtimeout') {
        for (index += 1; index < tokens.length && tokens[index]!.startsWith('-');) {
          if (tokens[index] === '--') {
            index += 1
            break
          }
          index += TIMEOUT_VALUE_FLAG.test(tokens[index]!) ? 2 : 1
        }
        index += 1
      } else {
        break
      }
    }
    const binary = tokens[index]
    if (binary !== undefined && ORCA_CLI_BASENAME.test(getCommandTokenPathBasename(binary))) {
      invocations.push(tokens.slice(index + 1))
    }
  }
  return invocations
}

/** Canonical form a child row carries for a worker wait; raw commands outgrow the operation preview. */
export const ORCA_ORCHESTRATION_WAIT_COMMAND = 'orca orchestration check --wait'
/** Canonical form a child row carries for a backgrounded worker-start command. */
export const ORCA_ORCHESTRATION_WORKER_START_COMMAND = 'orca orchestration worker-start'

function orchestrationInvocations(command: unknown, subcommand: string): string[][] {
  return typeof command === 'string' && command.includes('orchestration')
    ? orcaCliInvocations(orcaCliDisplayToolInput('Bash', command)).filter(
        (args) =>
          !args.includes('--help') &&
          findCliCommandIndex(args, [['orchestration', subcommand]], CLI_GLOBAL_VALUE_FLAGS) !== -1
      )
    : []
}

/** A command that blocks on `orca orchestration check --wait` is waiting on worker agents, not monitoring. */
export const runsOrcaOrchestrationWait = (command: unknown): boolean =>
  orchestrationInvocations(command, 'check').some((args) => args.includes('--wait'))

export const runsOrcaOrchestrationWorkerStart = (command: unknown): boolean =>
  orchestrationInvocations(command, 'worker-start').length > 0

export function runsOnlyOrcaOrchestrationWorkerCommands(command: string): boolean {
  if (!command.includes('orchestration') || /[<>]\(/.test(command)) {
    return false
  }
  const parts = shellSegments(command).filter((part) => part.trim())
  return (
    parts.length > 0 &&
    parts.every((part) => {
      if (ENV_ASSIGNMENT.test(part.trimStart()) && /\$\(|`/.test(part)) {
        return false
      }
      return runsOrcaOrchestrationWorkerStart(part) || runsOrcaOrchestrationWait(part)
    })
  )
}

export const isOrcaWorkerStartTool = (name: unknown, input: unknown): boolean =>
  typeof name === 'string' &&
  name.toLowerCase() === 'bash' &&
  input !== null &&
  typeof input === 'object' &&
  'command' in input &&
  runsOrcaOrchestrationWorkerStart(input.command)

/** The still-quoted words of each command on a shell command line, without redirections. */
function shellCommands(commandLine: string): string[][] {
  let words: string[] = []
  const commands = [words]
  for (const [, word, separator] of commandLine.matchAll(SHELL_PIECE)) {
    if (separator) {
      words = []
      commands.push(words)
    } else if (word) {
      words.push(word)
    }
  }
  return commands
}

function unquoteShellWord(word: string): string {
  return word.replace(
    SHELL_QUOTING,
    (_match, escaped?: string, single?: string, double?: string) =>
      escaped ?? single ?? double?.replace(/\\(["\\])/g, '$1') ?? ''
  )
}
