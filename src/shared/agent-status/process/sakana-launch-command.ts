const VALUE_FLAGS = new Set([
  '--model',
  '--effort',
  '--reasoning-effort',
  '--engine',
  '-C',
  '--cwd',
  '--cd',
  '--permission-mode',
  '-o',
  '--output-last-message'
])
const COMMANDS = new Set([
  'acp',
  'exec',
  'doctor',
  'login',
  'logout',
  'update',
  'install',
  'module',
  'show-license',
  'show-third-party-licenses'
])

// Only the initial subcommand matters. A model or a resume target can share its name.
export function isSakanaNonInteractiveCommand(tokens: readonly string[]): boolean {
  for (let index = 1; index < tokens.length; index++) {
    const arg = tokens[index]
    if (arg === '--help' || arg === '-h' || arg === '--version' || arg === '-V') {
      return true
    }
    if (VALUE_FLAGS.has(arg)) {
      index++
    } else if (arg === '--prompt' || arg.startsWith('--prompt=') || arg.startsWith('-p')) {
      return true
    } else if (!arg.startsWith('-')) {
      return COMMANDS.has(arg)
    }
  }
  return false
}
