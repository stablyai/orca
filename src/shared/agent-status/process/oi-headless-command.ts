import { isPrintModeHeadlessOneShotCommand, optionName } from './print-mode-headless-command'

// `oi`'s subcommands print and exit; only a bare `oi` (or `oi` with options) opens its TUI.
const OI_SUBCOMMANDS = new Set([
  'sessions',
  'log',
  'rewind',
  'checkpoint',
  'replay',
  'rpc',
  'serve',
  'secret',
  'mcp',
  'login',
  'logout',
  'usage',
  'models',
  'doctor',
  'update'
])

// Options that consume the next token, so their value is not mistaken for a subcommand.
const OI_VALUE_OPTIONS = new Set([
  '-s',
  '--session',
  '-m',
  '--model',
  '--effort',
  '--sandbox',
  '--write-root',
  '--plugin',
  '--db',
  '--output-format'
])

// `-p`/`--prompt` and `--prompt-file` run one headless turn; neither hosts the interactive TUI.
export function isOiHeadlessOneShotCommand(tokens: readonly string[]): boolean {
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
    if (name === '--prompt' || name === '--prompt-file') {
      return true
    }
    if (token.startsWith('-')) {
      if (OI_VALUE_OPTIONS.has(name) && token === name) {
        index += 1
      }
      continue
    }
    return OI_SUBCOMMANDS.has(token)
  }
  return false
}
