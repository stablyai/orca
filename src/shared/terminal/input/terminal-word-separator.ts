// xterm's default `wordSeparator`; desktop leaves the option unset unless the user customizes it.
export const TERMINAL_DEFAULT_WORD_SEPARATOR = ' ()[]{}\',"`'

/** Shows control characters as escapes, so a tab cannot hide in the settings field. */
export function formatTerminalWordSeparatorForEditing(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll('\t', '\\t').replaceAll('\n', '\\n')
}

/** Reads `\t`, `\n` and `\\` as the characters they name; any other backslash stays literal. */
export function parseTerminalWordSeparatorDraft(draft: string): string {
  let parsed = ''
  for (let index = 0; index < draft.length; index += 1) {
    const char = draft[index]
    if (char === '\\' && index + 1 < draft.length) {
      const next = draft[index + 1]
      if (next === 't') {
        parsed += '\t'
        index += 1
        continue
      }
      if (next === 'n') {
        parsed += '\n'
        index += 1
        continue
      }
      if (next === '\\') {
        parsed += '\\'
        index += 1
        continue
      }
    }
    parsed += char
  }
  return parsed
}

/** `separators` is xterm's `wordSeparator` option: the user's Word Separator setting, or the default. */
export function isTerminalWordSeparator(
  chars: string,
  separators = TERMINAL_DEFAULT_WORD_SEPARATOR
): boolean {
  return separators.includes(chars)
}
