const SUBCOMMANDS = new Set([
  'app-server',
  'update',
  'daemon',
  'plugin',
  'queue',
  'rsi',
  'extension',
  'worktree',
  'help'
])
const VALUE_OPTIONS = new Set([
  '-m',
  '--model',
  '--cwd',
  '--add-dir',
  '--config',
  '--home',
  '--permission-mode',
  '--resume',
  '--fork',
  '--cookbook',
  '--agent-preset',
  '--worktree-ref',
  '--worktree-feature',
  '--server-target',
  '--server-url'
])

// Never paste interactive follow-ups into a one-shot prompt, an app-server, or a maintenance job.
export function isNcaHeadlessCommand(tokens: readonly string[]): boolean {
  for (let i = 1; i < tokens.length; i++) {
    const token = tokens[i]
    if (token === '--') {
      return false
    }
    if (VALUE_OPTIONS.has(token)) {
      i++
      continue
    }
    if (token.startsWith('-p') || /^--prompt(?:-file)?(?:=|$)/.test(token)) {
      return true
    }
    if (SUBCOMMANDS.has(token) || ['--help', '-h', '--version', '-V'].includes(token)) {
      return true
    }
  }
  return false
}
