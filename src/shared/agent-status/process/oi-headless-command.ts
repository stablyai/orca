// oi's flags are exact words: no `--flag=value`, no abbreviations, and `--` is not special.
const OI_PROMPT_FLAGS = new Set(['-p', '--print', '--prompt-file'])

// Options that consume the next token, so its value is not mistaken for a one-shot command.
const OI_VALUE_OPTIONS = new Set([
  '-s',
  '--session',
  '-m',
  '--model',
  '--effort',
  '--sandbox',
  '--db',
  '--write-root',
  '--plugin',
  '--image',
  '--file',
  '--output-format'
])

// `-p`/`--print` runs a headless task, a subcommand prints and exits, and any other positional word
// is a one-shot prompt (`oi fix the tests`); only a bare `oi` (or `oi` with flags) opens its TUI.
export function isOiHeadlessOneShotCommand(tokens: readonly string[]): boolean {
  for (let index = 1; index < tokens.length; index += 1) {
    const token = tokens[index]!
    if (OI_PROMPT_FLAGS.has(token)) {
      return true
    }
    if (token.startsWith('-')) {
      if (OI_VALUE_OPTIONS.has(token)) {
        index += 1
      }
      continue
    }
    return true
  }
  return false
}
