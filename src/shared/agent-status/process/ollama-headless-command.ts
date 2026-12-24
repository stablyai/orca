const OLLAMA_NON_INTERACTIVE_SUBCOMMANDS = new Set([
  'serve',
  'start',
  'create',
  'show',
  'stop',
  'pull',
  'push',
  'list',
  'ls',
  'ps',
  'cp',
  'rm',
  'signin',
  'signout',
  'help'
])

const OLLAMA_RUN_VALUE_FLAGS = new Set(['--format', '--keepalive', '--dimensions'])

// Ollama subcommands other than interactive `ollama run <model>` (without inline prompt) are non-interactive.
export function isOllamaHeadlessOneShotCommand(tokens: readonly string[]): boolean {
  const args = tokens.slice(1)
  if (args.length === 0) {
    return true
  }
  const first = args[0]!.toLowerCase()
  if (first === '-v' || first === '--version' || first === '-h' || first === '--help') {
    return true
  }
  if (OLLAMA_NON_INTERACTIVE_SUBCOMMANDS.has(first)) {
    return true
  }
  if (first === 'run') {
    let positional = 0
    for (let i = 1; i < args.length; i += 1) {
      const token = args[i]!
      if (token === '--') {
        positional += args.length - i - 1
        break
      }
      const lower = token.toLowerCase()
      if (lower === '-h' || lower === '--help') {
        return true
      }
      if (OLLAMA_RUN_VALUE_FLAGS.has(lower)) {
        i += 1
        continue
      }
      if (token.startsWith('-')) {
        continue
      }
      positional += 1
    }
    // `ollama run <model> <prompt...>` exits after one reply; `ollama run <model>` stays interactive.
    return positional >= 2
  }
  return false
}
