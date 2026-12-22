const SUBCOMMANDS = new Set([
  'login',
  'setup',
  'logout',
  'whoami',
  'sync',
  'keys',
  'update',
  'sessions',
  'providers',
  'models',
  'harnesses',
  'verify',
  'mcp',
  'privacy',
  'plugin',
  'ui',
  'trust',
  'insights',
  'vet',
  'acp',
  'hunt',
  'help'
])

const VALUE_OPTIONS = new Set([
  '--append-system-prompt-file',
  '--output',
  '-n',
  '--name',
  '--provider',
  '-m',
  '--model',
  '--harness',
  '--mode',
  '--base-url',
  '--api-key',
  '--compact-at',
  '--context-window',
  '-C',
  '--cwd'
])

const EXIT_OPTIONS = new Set(['-h', '--help', '-V', '--version', '--print'])

export function isLumoNonInteractiveCommand(tokens: readonly string[]): boolean {
  for (let index = 1; index < tokens.length; index += 1) {
    const token = tokens[index] ?? ''
    if (token === '--') {
      break
    }
    if (EXIT_OPTIONS.has(token) || token.startsWith('-p') || token.startsWith('--print=')) {
      return true
    }
    if (VALUE_OPTIONS.has(token)) {
      index += 1
    } else if (token === '-r' || token === '--resume') {
      const session = tokens[index + 1]
      if (session && !session.startsWith('-')) {
        index += 1
      }
    } else if (SUBCOMMANDS.has(token)) {
      return true
    }
  }
  return false
}
