import { optionName } from './print-mode-headless-command'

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
  const first = tokens[0]?.split(/[\\/]/).pop()?.toLowerCase() ?? ''
  if (!/^python(?:\d+(?:\.\d+)*)?(?:\.exe)?$/.test(first)) {
    return 1
  }
  for (let index = 1; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (token === '-m' && tokens[index + 1]) {
      return index + 2
    }
    if (!token.startsWith('-')) {
      return index + 1
    }
  }
  return tokens.length
}

/** Headless `-p/--print` runs and utility subcommands cannot host an interactive Freehand pane. */
export function isFreehandHeadlessOneShotCommand(tokens: readonly string[]): boolean {
  const start = freehandArgsStartIndex(tokens)
  let sawPositional = false
  for (let index = start; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (token === '--') {
      return false
    }
    if (token.startsWith('-')) {
      const name = optionName(token)
      if (FREEHAND_PRINT_FLAGS.has(name)) {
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
    if (!sawPositional) {
      sawPositional = true
      if (FREEHAND_NON_INTERACTIVE_SUBCOMMANDS.has(token)) {
        return true
      }
    }
  }
  return false
}
