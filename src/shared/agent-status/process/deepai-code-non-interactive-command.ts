const CHAT_VALUE_OPTIONS = new Set([
  '--base-dir',
  '--log-level',
  '--output-format',
  '--model',
  '--mode',
  '--resume',
  '-r'
])
const EXIT_OPTIONS = new Set(['--print', '--help', '--version', '--completions', '--wizard'])

/** Only `deepai-code chat` opens the terminal interface; the bare command and every other subcommand serve or exit. */
export function isDeepAiCodeNonInteractiveCommand(tokens: readonly string[]): boolean {
  let sawChat = false
  for (let index = 1; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (token === '--') {
      return !sawChat
    }
    // Short options cluster (`-cp hi` prints).
    if (EXIT_OPTIONS.has(token.split('=', 1)[0]) || /^-[a-z]*[phv]/.test(token)) {
      return true
    }
    if (CHAT_VALUE_OPTIONS.has(token)) {
      index += 1
      continue
    }
    if (token.startsWith('-') || sawChat) {
      continue
    }
    if (token !== 'chat') {
      return true
    }
    sawChat = true
  }
  return !sawChat
}
