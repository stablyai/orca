import { optionName } from './print-mode-headless-command'

// Flags that take a following value. A prompt may itself start with `-`, so these always consume it.
const VALUE_FLAGS = new Set([
  '-p',
  '--prompt',
  '--attach',
  '--device',
  '-m',
  '--model',
  '--effort',
  '--skill',
  '--project',
  '--fork',
  '--side',
  '-C',
  '--cwd',
  '--add-dir',
  '-o',
  '--output-last-message',
  '--timeout',
  '--events-file',
  '--on-interaction'
])

// These take a value only when the next token is not another flag.
const OPTIONAL_VALUE_FLAGS = new Set(['--resume', '--worktree', '--verbose', '--save-assets'])

const NON_INTERACTIVE_FLAGS = new Set([
  '--json',
  '--non-interactive',
  '-h',
  '--help',
  '-V',
  '--version'
])

// `perplexity computer` is the interactive session. Every other invocation (login, connect,
// doctor, `computer exec`, `--json`) exits or never opens a composer, so it cannot take a pane prompt.
export function isPerplexityHeadlessOneShotCommand(tokens: readonly string[]): boolean {
  let nonInteractive = false
  const positionals: string[] = []
  for (let index = 1; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (token === '--') {
      positionals.push(...tokens.slice(index + 1))
      break
    }
    if (!token.startsWith('-')) {
      positionals.push(token)
      continue
    }
    const name = optionName(token)
    if (NON_INTERACTIVE_FLAGS.has(name)) {
      nonInteractive = true
    }
    if (token.includes('=')) {
      continue
    }
    const next = tokens[index + 1]
    if (VALUE_FLAGS.has(name) && next !== undefined) {
      index += 1
    } else if (OPTIONAL_VALUE_FLAGS.has(name) && next !== undefined && !next.startsWith('-')) {
      index += 1
    }
  }
  return !(positionals.length === 1 && positionals[0] === 'computer' && !nonInteractive)
}
