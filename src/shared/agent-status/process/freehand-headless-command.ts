import { isPrintModeHeadlessOneShotCommand, optionName } from './print-mode-headless-command'

// `freehand`'s subcommands print and exit; only a bare `freehand` (or `freehand` with session options) opens its REPL.
const FREEHAND_SUBCOMMANDS = new Set([
  'login',
  'logout',
  'status',
  'models',
  'sessions',
  'trace',
  'skills',
  'mcp',
  'acp',
  'web',
  'stats',
  'doctor',
  'gc',
  'update',
  'check'
])

// Options that take the next token as their value, so it is not mistaken for a subcommand.
const FREEHAND_VALUE_OPTIONS = new Set([
  '--model',
  '--effort',
  '--provider',
  '--api-base',
  '--api-key-env',
  '--resume'
])

// `-p`/`--print` runs one headless task; neither it nor a subcommand hosts the REPL.
export function isFreehandHeadlessOneShotCommand(tokens: readonly string[]): boolean {
  if (isPrintModeHeadlessOneShotCommand(tokens)) {
    return true
  }
  for (let index = 1; index < tokens.length; index += 1) {
    const token = tokens[index]!
    // Why: `--` ends option parsing, so a prompt that reads like a subcommand is still a prompt.
    if (token === '--') {
      return false
    }
    const name = optionName(token)
    if (token.startsWith('-')) {
      if (FREEHAND_VALUE_OPTIONS.has(name) && token === name) {
        index += 1
      }
      continue
    }
    return FREEHAND_SUBCOMMANDS.has(token)
  }
  return false
}
