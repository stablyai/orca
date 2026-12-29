import { isPrintModeHeadlessOneShotCommand } from './print-mode-headless-command'

// Session flags that take the next token in Reasonix's TUI (`newTUIFlags` plus `normalizeOptionalResumeArg`),
// so a `run` written as a directory, model, or resume query is that flag's value rather than the verb.
const REASONIX_VALUE_FLAGS = new Set([
  '--model',
  '--preset',
  '--profile',
  '--agent-composition',
  '--dir',
  '--add-dir',
  '--allowed-tools',
  '--allowedTools',
  '--effort',
  '--max-steps',
  '--permission-mode',
  '--resume',
  '-r'
])

// Reasonix runs headless via `-p`/`--print` or when `run` or `subagent run` comes first after the leading flags.
// ps drops quotes, so `run` inside a `tui`/`chat`/`code` prompt or a flag value is ordinary text, not the verb.
export function isReasonixHeadlessOneShotCommand(tokens: readonly string[]): boolean {
  if (isPrintModeHeadlessOneShotCommand(tokens)) {
    return true
  }
  for (let index = 1; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (token === '--') {
      return false
    }
    if (REASONIX_VALUE_FLAGS.has(token)) {
      // `--` still ends option parsing from a value slot, which keeps the line the TUI's.
      if (tokens[index + 1] === '--') {
        return false
      }
      index += 1
      continue
    }
    if (token.startsWith('-')) {
      continue
    }
    return token === 'run' || (token === 'subagent' && tokens[index + 1] === 'run')
  }
  return false
}
