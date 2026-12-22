import { isInterpreterProcessName, scanInterpreterArgv } from './agent-command-line-entrypoint'
import { optionName } from './print-mode-headless-command'

const PROCESS_EXTENSION_RE = /\.(?:exe|cmd|bat|ps1)$/i
const FREEHAND_PRINT_FLAGS = new Set(['-p', '--print', '-h', '--help', '--version'])
const FREEHAND_VALUE_OPTIONS = new Set([
  '--model',
  '--effort',
  '--provider',
  '--api-base',
  '--api-key-env'
])
const FREEHAND_NON_INTERACTIVE_SUBCOMMANDS = new Set([
  'acp',
  'login',
  'logout',
  'status',
  'models',
  'sessions',
  'trace',
  'skills',
  'mcp',
  'web',
  'stats',
  'doctor',
  'gc',
  'update',
  'check'
])

function freehandArgsStartIndex(tokens: readonly string[]): number {
  const rawFirst = tokens[0]?.trim().replace(/^["']|["']$/g, '') ?? ''
  const first = (rawFirst.split(/[\\/]/).pop()?.toLowerCase() ?? '').replace(
    PROCESS_EXTENSION_RE,
    ''
  )
  if (!isInterpreterProcessName(first)) {
    return 1
  }
  const entrypoint = scanInterpreterArgv(tokens, first)
  return entrypoint && !('inlineSourceIndex' in entrypoint) ? entrypoint.index + 1 : tokens.length
}

/** Headless `-p/--print` runs and utility subcommands cannot host an interactive Freehand pane. */
export function isFreehandHeadlessOneShotCommand(tokens: readonly string[]): boolean {
  const start = freehandArgsStartIndex(tokens)
  // Mirror freehand/cli.py `first_message`: a first non-subcommand positional is stripped before subcommand parsing.
  let positionalCount = 0
  for (let index = start; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (token === '--') {
      return false
    }
    if (token.startsWith('-')) {
      const name = optionName(token)
      if (FREEHAND_PRINT_FLAGS.has(name) || (token.startsWith('-p') && token.length > 2)) {
        return true
      }
      if (FREEHAND_VALUE_OPTIONS.has(name) && !token.includes('=')) {
        index += 1
      } else if (
        name === '--resume' &&
        !token.includes('=') &&
        tokens[index + 1] &&
        !tokens[index + 1].startsWith('-') &&
        !FREEHAND_NON_INTERACTIVE_SUBCOMMANDS.has(tokens[index + 1])
      ) {
        index += 1
      }
      continue
    }
    positionalCount += 1
    if (positionalCount <= 2 && FREEHAND_NON_INTERACTIVE_SUBCOMMANDS.has(token)) {
      return true
    }
  }
  return false
}
